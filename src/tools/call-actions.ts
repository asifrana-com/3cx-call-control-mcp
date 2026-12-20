// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Write tools that act on live calls: place, transfer and route. Each is a preview tool
 * (describes exactly what will happen, returns a confirmation token) and a commit tool
 * (same arguments plus the token).
 *
 * 3CX holds these requests open until the call reaches a final state, so they are never
 * retried; a timeout on our side is reported as "pending", not as a failure.
 */

import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import { dnPath, ThreeCxHttpError, ThreeCxNetworkError } from '../client.js';
import { describe3cxError } from '../advice.js';
import { KIND_LABEL, lookupNumber, type DnInfo, type DnKind, type LookupResult } from '../directory.js';
import { readOnlyTool, writeTool } from '../lib/annotations.js';
import { ToolInputError, toolError, type ToolErrorResult } from '../lib/errors.js';
import { cleanText, okResult, UNTRUSTED_NOTICE } from '../lib/format.js';
import { explainFailure } from '../lib/preview.js';
import {
  digitsOf,
  dnSchema,
  formatParticipant,
  normalizeDialString,
  normalizeParticipant,
  participantOut,
  runTool,
  stripUndefined,
  type CcDevice,
  type CcParticipant,
  type ToolContext,
} from './shared.js';

// ---- Shared pieces ----

const DEST_TYPES = ['extension', 'queue', 'ring_group', 'ivr', 'voicemail', 'external'] as const;
type DestType = (typeof DEST_TYPES)[number];

const destinationSchema = z
  .object({
    type: z
      .enum(DEST_TYPES)
      .describe('extension (a person), queue, ring_group, ivr (digital receptionist), voicemail (an extension\'s voicemail box) or external (an outside phone number).'),
    number: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .describe('Internal number such as "102" or "800"; for voicemail, the extension whose box it is; for external, the full number with country code, e.g. "+1 555 0142".'),
  })
  .strict();

type DestinationInput = z.infer<typeof destinationSchema>;

const PREFIX: Record<Exclude<DestType, 'external'>, string> = {
  extension: 'Extension',
  queue: 'Queue',
  ring_group: 'RingGroup',
  ivr: 'IVR',
  voicemail: 'VoiceMail',
};

const destinationOut = z.object({
  type: z.enum(DEST_TYPES),
  number: z.string(),
  name: z.string().optional(),
  departments: z.array(z.string()).optional(),
  verified: z.boolean().describe('true when the number was found in the 3CX directory.'),
  dial_string: z.string().describe('Exactly what will be sent to 3CX.'),
});

type ResolvedDestination = z.infer<typeof destinationOut> & { label: string; warnings: string[] };

const confirmationOut = {
  confirmation_token: z.string().describe('Pass to the matching commit tool with exactly the same arguments.'),
  expires_at: z.string(),
  warnings: z.array(z.string()).optional(),
};

const commitOut = z.object({
  action: z.string(),
  outcome: z
    .enum(['succeeded', 'failed', 'accepted', 'pending', 'unknown'])
    .describe('succeeded/failed: 3CX reported the final state. accepted: 3CX took the request and is still working on it. pending: no answer in time; the action may still complete. unknown: 3CX answered without a recognisable status.'),
  summary: z.string(),
  final_status: z.string().optional().describe('finalstatus exactly as 3CX reported it.'),
  reason: z.string().optional(),
  participant: participantOut.optional(),
  next_step: z.string().optional(),
});

function describeDn(info: DnInfo): string {
  const name = info.name ? ` (${info.name})` : '';
  return `${KIND_LABEL[info.kind]} ${info.number}${name}`;
}

/** Plain words for a destination as given, e.g. "queue 800". */
function destinationWords(dest: DestinationInput): string {
  if (dest.type === 'external') return `outside number ${normalizeDialString(dest.number)}`;
  if (dest.type === 'voicemail') return `the voicemail of extension ${dest.number.trim()}`;
  return `${KIND_LABEL[dest.type]} ${dest.number.trim()}`;
}

function expectedKind(type: DestType): DnKind | undefined {
  if (type === 'extension' || type === 'voicemail') return 'extension';
  if (type === 'queue' || type === 'ring_group' || type === 'ivr') return type;
  return undefined;
}

/** Checks a structured destination against the directory and builds the string 3CX expects. */
async function resolveDestination(ctx: ToolContext, dest: DestinationInput): Promise<ResolvedDestination> {
  const warnings: string[] = [];
  if (dest.type === 'external') {
    const number = normalizeDialString(dest.number);
    if (digitsOf(number).length < 3 || /[*#]/.test(number)) {
      throw new ToolInputError({
        cause: `"${cleanText(dest.number, 40)}" is not a phone number that can be dialled.`,
        field: 'destination.number',
        next_step: 'Give the full number with country code, e.g. "+1 555 0142".',
      });
    }
    if (!number.startsWith('+') && number.length <= 6) {
      const lookup = await lookupNumber(ctx.client, number);
      if (lookup.found) {
        warnings.push(`${number} is also ${describeDn(lookup.found)} in this phone system. If you meant that, use type "${lookup.found.kind}".`);
      }
    }
    return {
      type: 'external',
      number,
      verified: false,
      dial_string: `External..${number}`,
      label: `outside number ${number} (dialled through the outbound rules)`,
      warnings,
    };
  }

  const parsed = dnSchema.safeParse(dest.number);
  if (!parsed.success) {
    throw new ToolInputError({
      cause: `"${cleanText(dest.number, 40)}" is not an internal number.`,
      field: 'destination.number',
      next_step: 'Use the internal number only, e.g. "102". For outside numbers use type "external".',
    });
  }
  const number = parsed.data;
  const want = expectedKind(dest.type) as DnKind;
  const lookup = await lookupNumber(ctx.client, number);
  const dial = `${PREFIX[dest.type]}.${number}.`;
  const typeLabel = dest.type === 'voicemail' ? 'voicemail of extension' : KIND_LABEL[want];

  if (lookup.unavailable) {
    warnings.push(`Could not check ${number} in the directory (${lookup.unavailable.cause}) It will be sent as ${typeLabel} ${number} unverified.`);
    return { type: dest.type, number, verified: false, dial_string: dial, label: `${typeLabel} ${number} (not verified)`, warnings };
  }
  if (!lookup.found) {
    const where = want === 'extension' ? 'threecx_extensions_list' : 'threecx_destinations_list';
    throw new ToolInputError({
      cause: `There is no ${KIND_LABEL[want]} ${number} in this phone system.`,
      field: 'destination.number',
      next_step: `Find the right number with ${where}.`,
    });
  }
  if (lookup.found.kind !== want) {
    throw new ToolInputError({
      cause: `${number} is ${describeDn(lookup.found)}, not ${dest.type === 'voicemail' ? 'an extension with voicemail' : `a ${KIND_LABEL[want]}`}.`,
      field: 'destination.type',
      valid_values: [lookup.found.kind],
      next_step: `Use type "${lookup.found.kind}" for this number, or pick a different number.`,
    });
  }
  const info = lookup.found;
  const label = dest.type === 'voicemail' ? `the voicemail box of extension ${number}${info.name ? ` (${info.name})` : ''}` : describeDn(info);
  return {
    type: dest.type,
    number,
    name: info.name,
    departments: info.departments.length ? info.departments : undefined,
    verified: true,
    dial_string: dial,
    label,
    warnings,
  };
}

async function getParticipant(ctx: ToolContext, dn: string, participantId: number): Promise<CcParticipant | undefined> {
  try {
    const raw = await ctx.client.ccGet<unknown>(`/${dnPath(dn)}/participants/${participantId}`);
    return normalizeParticipant(raw);
  } catch (err) {
    if (err instanceof ThreeCxHttpError && err.status === 404) return undefined;
    throw err;
  }
}

function callEnded(dn: string, participantId: number): ToolInputError {
  return new ToolInputError({
    cause: `Extension ${dn} has no call with participant ID ${participantId}. The call may have ended.`,
    field: 'participant_id',
    next_step: 'Run threecx_calls_list to get the current participant IDs.',
  });
}

function otherPartyLabel(p: CcParticipant): string {
  const name = cleanText(p.party_caller_name, 60);
  const number = cleanText(p.party_caller_id, 40) ?? cleanText(p.party_dn, 20);
  if (name && number) return `"${name}" (${number})`;
  if (name) return `"${name}"`;
  return number ?? 'an unknown caller';
}

const SUCCESS = /success|connected|answered|delivered|transferred|routed|diverted|^ok$|^done$|complete/i;
const FAILURE = /fail|busy|reject|no.?answer|cancel|error|unavailable|not.?registered|timeout|declin|abort|denied|not.?connected|unreachable/i;

interface ActionResponse {
  finalstatus?: unknown;
  reason?: unknown;
  reasontext?: unknown;
  result?: unknown;
}

/** Interprets a call action response without assuming every finalstatus value is known. */
function interpret(status: number, data: ActionResponse | undefined) {
  const final = cleanText(data?.finalstatus, 60);
  const reason = cleanText(data?.reasontext, 200) ?? cleanText(data?.reason, 60);
  const participant = normalizeParticipant(data?.result);
  let outcome: 'succeeded' | 'failed' | 'accepted' | 'unknown';
  if (final && FAILURE.test(final)) outcome = 'failed';
  else if (final && SUCCESS.test(final)) outcome = 'succeeded';
  else if (status === 202) outcome = 'accepted';
  else outcome = 'unknown';
  return { outcome, final_status: final, reason: reason && reason.toLowerCase() !== 'none' ? reason : undefined, participant };
}

interface CommitInfo {
  action: string;
  doing: string;
  summary: string;
  failedNextStep: string;
  dn: string;
}

/** Sends a call action and turns the answer (or a timeout) into a result. */
async function sendAction(ctx: ToolContext, path: string, body: Record<string, unknown>, info: CommitInfo) {
  let response: { status: number; data: ActionResponse | undefined };
  try {
    response = await ctx.client.ccAction<ActionResponse>(path, body);
  } catch (err) {
    if (err instanceof ThreeCxNetworkError && err.timedOut) {
      return okResult(
        stripUndefined({
          action: info.action,
          outcome: 'pending' as const,
          summary: `${info.summary} 3CX did not confirm in time; the request may still be in progress.`,
          next_step: 'Check threecx_calls_list before trying again, so nobody is called twice.',
        }),
      );
    }
    if (err instanceof ThreeCxHttpError || err instanceof ThreeCxNetworkError) {
      return toolError(describe3cxError(err, { dn: info.dn, doing: info.doing }));
    }
    throw err;
  }
  const r = interpret(response.status, response.data);
  if (r.outcome === 'failed') {
    return toolError({
      cause: `3CX reported that it could not ${info.doing}: ${r.final_status}${r.reason ? ` (${r.reason})` : ''}.`,
      status: response.status,
      next_step: info.failedNextStep,
    });
  }
  const tail =
    r.outcome === 'succeeded'
      ? ' 3CX reported success.'
      : r.outcome === 'accepted'
        ? ' 3CX accepted the request and is still connecting the call.'
        : ' 3CX accepted the request.';
  return okResult(
    stripUndefined({
      action: info.action,
      outcome: r.outcome,
      summary: info.summary + tail,
      final_status: r.final_status,
      reason: r.reason,
      participant: r.participant ? formatParticipant(r.participant, false) : undefined,
      next_step: r.outcome === 'succeeded' ? undefined : 'Run threecx_calls_list to see where the call is now.',
    }),
  );
}

function tokenArgs<T extends { confirmation_token: string }>(args: T): Omit<T, 'confirmation_token'> {
  const { confirmation_token: _token, ...rest } = args;
  return rest;
}

function consumeOrError(
  ctx: ToolContext,
  action: string,
  previewTool: string,
  args: { confirmation_token: string },
): { error: ToolErrorResult } | { bound: Record<string, string | number | boolean> } {
  const result = ctx.tokens.consume(args.confirmation_token, action, tokenArgs(args));
  if (!result.ok) {
    const e = explainFailure(result.reason, previewTool);
    return { error: toolError({ ...e, field: 'confirmation_token' }) };
  }
  return { bound: result.bound };
}

const tokenField = z.string().min(10).max(2000).describe('confirmation_token from the preview tool.');

// ---- Place a call ----

const placeArgs = {
  from_extension: dnSchema.describe('Extension whose phone makes the call, e.g. "101".'),
  to: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .describe('Number to call: an internal number such as "102" or an outside number with country code, e.g. "+1 555 0142".'),
  device_id: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .describe('Which phone or app of the extension to use, from threecx_extension_get. Required when the extension has more than one signed in.'),
  ring_timeout_seconds: z.number().int().min(5).max(120).default(30).describe('How long to try before giving up (5-120 s, default 30).'),
};

// ---- Transfer and route ----

const transferArgs = {
  extension: dnSchema.describe('The monitored extension that is on the call, e.g. "101".'),
  participant_id: z.number().int().min(0).describe("participant_id of that extension's side of the call, from threecx_calls_list."),
  destination: destinationSchema,
};

const routeArgs = {
  ...transferArgs,
  mode: z
    .enum(['divert', 'route_to'])
    .describe('divert: stop ringing this extension and send the ringing call to the destination instead. route_to: also ring the destination; the call moves there when it answers, and stays put if it does not.'),
  ring_timeout_seconds: z.number().int().min(5).max(120).default(30).describe('route_to only: how long to ring the destination (5-120 s, default 30).'),
};

export function registerCallActionTools(server: McpServer, ctx: ToolContext): void {
  const ttl = ctx.tokens.ttlSeconds;

  // ---- threecx_call_place_preview ----
  server.registerTool(
    'threecx_call_place_preview',
    {
      // A preview changes nothing in 3CX, so it is marked read-only.
      ...readOnlyTool('Preview placing a call'),
      description:
        "Shows exactly what placing a call would do, without calling anyone: which extension and which of its phones will make the call, and what the number to call is (a person, queue, ring group or outside number). Returns a confirmation_token for threecx_call_place_commit. " +
        `The token works once, for ${ttl} seconds, with exactly the same arguments. ` +
        'If the extension has several phones or apps signed in, device_id must be given; the error lists them.',
      inputSchema: z.object(placeArgs).strict(),
      outputSchema: z.object({
        summary: z.string(),
        from: z.object({
          extension: z.string(),
          name: z.string().optional(),
          device_id: z.string(),
          device: z.string().optional().describe('Phone or app model as reported by the device.'),
        }),
        to: z.object({
          number: z.string(),
          kind: z.string().describe('extension, queue, ring_group, ivr or external.'),
          name: z.string().optional(),
          departments: z.array(z.string()).optional(),
        }),
        ring_timeout_seconds: z.number(),
        ...confirmationOut,
      }),
    },
    async (args) =>
      runTool(
        'threecx_call_place_preview',
        async () => {
          const dn = args.from_extension;
          const devices = ((await ctx.client.ccGet<CcDevice[]>(`/${dnPath(dn)}/devices`)) ?? []).filter((d) => d.device_id);
          const choices = devices.map((d) => `${d.device_id}${d.user_agent ? ` (${cleanText(d.user_agent, 80)})` : ''}`);
          if (devices.length === 0) {
            throw new ToolInputError({
              cause: `Extension ${dn} has no phone or app signed in, so there is nothing to make the call from.`,
              field: 'from_extension',
              next_step: 'Ask the person to sign in to a 3CX phone or app, or choose another extension (threecx_extensions_list with registered_only).',
            });
          }
          let device: CcDevice | undefined;
          if (args.device_id) {
            device = devices.find((d) => d.device_id === args.device_id);
            if (!device) {
              throw new ToolInputError({
                cause: `Extension ${dn} has no phone with device_id "${cleanText(args.device_id, 80)}".`,
                field: 'device_id',
                valid_values: choices,
                next_step: 'Use one of the listed device IDs, or run threecx_extension_get to see them.',
              });
            }
          } else if (devices.length > 1) {
            throw new ToolInputError({
              cause: `Extension ${dn} has ${devices.length} phones or apps signed in. Choose which one makes the call.`,
              field: 'device_id',
              valid_values: choices,
              next_step: 'Repeat the preview with device_id set to one of the listed IDs (ask the user which phone if unsure).',
            });
          } else {
            device = devices[0];
          }
          const deviceId = String(device?.device_id);

          const to = normalizeDialString(args.to);
          if (digitsOf(to).length === 0) {
            throw new ToolInputError({ cause: `"${cleanText(args.to, 40)}" is not a number that can be dialled.`, field: 'to', next_step: 'Give an extension number or a phone number with country code.' });
          }
          const warnings: string[] = [];
          const [fromLookup, toLookup] = await Promise.all([
            lookupNumber(ctx.client, dn),
            !to.startsWith('+') && /^[0-9*#]{1,10}$/.test(to) ? lookupNumber(ctx.client, to) : Promise.resolve<LookupResult>({}),
          ]);
          if (fromLookup.unavailable) warnings.push('Names could not be looked up because the Configuration API is not available.');
          const target = toLookup.found;
          if (target?.kind === 'extension' && target.number === dn) {
            throw new ToolInputError({ cause: `Extension ${dn} cannot call itself.`, field: 'to', next_step: 'Choose a different number to call.' });
          }
          if (target?.kind === 'extension' && target.registered === false) {
            warnings.push(`Extension ${target.number} has no phone signed in; the call will go to its forwarding rules (often voicemail).`);
          }

          const fromName = fromLookup.found?.name;
          const deviceLabel = cleanText(device?.user_agent, 80);
          const toLabel = target ? describeDn(target) : `outside number ${to} (dialled through the outbound rules)`;
          const summary =
            `Extension ${dn}${fromName ? ` (${fromName})` : ''} will call ${toLabel} from ${deviceLabel ? `the ${deviceLabel}` : 'its phone'} [device ${deviceId}]. ` +
            'Depending on the phone, it rings first and dials when answered, or dials straight away.';

          const issued = ctx.tokens.issue('place_call', args, { device_id: deviceId, destination: to });
          return okResult(
            stripUndefined({
              summary,
              from: stripUndefined({ extension: dn, name: fromName, device_id: deviceId, device: deviceLabel }),
              to: stripUndefined({
                number: to,
                kind: target?.kind ?? 'external',
                name: target?.name,
                departments: target?.departments.length ? target.departments : undefined,
              }),
              ring_timeout_seconds: args.ring_timeout_seconds,
              confirmation_token: issued.token,
              expires_at: issued.expiresAt,
              warnings: warnings.length ? warnings : undefined,
            }),
          );
        },
        { dn: args.from_extension },
      ),
  );

  // ---- threecx_call_place_commit ----
  server.registerTool(
    'threecx_call_place_commit',
    {
      ...writeTool('Place a call', { destructive: false, idempotent: false }),
      description:
        'Places the call shown by threecx_call_place_preview: the chosen phone of the extension calls the number. Pass exactly the same arguments as the preview plus its confirmation_token. ' +
        'Each token works once. The answer can take up to the ring timeout; if 3CX does not confirm in time the outcome is "pending" and the call may still go through, so check threecx_calls_list before trying again.',
      inputSchema: z.object({ ...placeArgs, confirmation_token: tokenField }).strict(),
      outputSchema: commitOut,
    },
    async (args) =>
      runTool(
        'threecx_call_place_commit',
        async () => {
          const checked = consumeOrError(ctx, 'place_call', 'threecx_call_place_preview', args);
          if ('error' in checked) return checked.error;
          const deviceId = String(checked.bound.device_id);
          const destination = String(checked.bound.destination);
          const dn = args.from_extension;
          return sendAction(
            ctx,
            `/${dnPath(dn)}/devices/${encodeURIComponent(deviceId)}/makecall`,
            { destination, timeout: args.ring_timeout_seconds },
            {
              action: 'place_call',
              doing: 'place the call',
              dn,
              summary: `Extension ${dn} is calling ${destination} from device ${deviceId}.`,
              failedNextStep: 'Check the phone is signed in and the number is right (threecx_extension_get), then preview again.',
            },
          );
        },
        { dn: args.from_extension, doing: 'place the call' },
      ),
  );

  // ---- threecx_call_transfer_preview ----
  server.registerTool(
    'threecx_call_transfer_preview',
    {
      // A preview changes nothing in 3CX, so it is marked read-only.
      ...readOnlyTool('Preview transferring a call'),
      description:
        'Shows exactly what a transfer would do, without changing the call: which call (extension, caller name and number) and where it would go (a person, queue, ring group, IVR, voicemail box or outside number). Returns a confirmation_token for threecx_call_transfer_commit. ' +
        `Works only on a connected (talking) call; for a ringing call use threecx_call_route_preview. The token works once, for ${ttl} seconds. ` +
        'This is a blind transfer: 3CX holds the caller while it tries the destination and returns the call to the extension if it fails. The 3CX API has no attended (announced) transfer.',
      inputSchema: z.object(transferArgs).strict(),
      outputSchema: z.object({
        summary: z.string(),
        call: z.object({
          extension: z.string(),
          participant_id: z.number(),
          call_id: z.number().optional(),
          status: z.string().optional(),
          other_party: participantOut.shape.other_party,
        }),
        destination: destinationOut,
        ...confirmationOut,
        data_notice: z.string(),
      }),
    },
    async (args) =>
      runTool(
        'threecx_call_transfer_preview',
        async () => {
          const dn = args.extension;
          const p = await getParticipant(ctx, dn, args.participant_id);
          if (!p) throw callEnded(dn, args.participant_id);
          const status = (p.status ?? '').toLowerCase();
          if (status !== 'connected') {
            throw new ToolInputError({
              cause: `The call is ${cleanText(p.status, 30) ?? 'not connected'}, and only a connected (talking) call can be transferred.`,
              field: 'participant_id',
              next_step: status === 'ringing' ? 'Use threecx_call_route_preview with mode "divert" or "route_to" for a ringing call.' : 'Wait until the call is answered, or check threecx_calls_list.',
            });
          }
          const dest = await resolveDestination(ctx, args.destination);
          if (dest.type === 'extension' && dest.number === dn) {
            throw new ToolInputError({ cause: `The call is already on extension ${dn}.`, field: 'destination.number', next_step: 'Choose a different destination.' });
          }
          const formatted = formatParticipant(p, false);
          const summary = `Transfer the call between extension ${dn} and ${otherPartyLabel(p)} to ${dest.label}. Extension ${dn} leaves the call when the transfer succeeds.`;
          const issued = ctx.tokens.issue('transfer_call', args, { call_id: p.callid ?? -1, destination: dest.dial_string });
          return okResult(
            stripUndefined({
              summary,
              call: stripUndefined({ extension: dn, participant_id: p.id, call_id: formatted.call_id, status: formatted.status, other_party: formatted.other_party }),
              destination: stripUndefined({ type: dest.type, number: dest.number, name: dest.name, departments: dest.departments, verified: dest.verified, dial_string: dest.dial_string }),
              confirmation_token: issued.token,
              expires_at: issued.expiresAt,
              warnings: dest.warnings.length ? dest.warnings : undefined,
              data_notice: UNTRUSTED_NOTICE,
            }),
          );
        },
        { dn: args.extension, doing: 'read the call' },
      ),
  );

  // ---- threecx_call_transfer_commit ----
  server.registerTool(
    'threecx_call_transfer_commit',
    {
      ...writeTool('Transfer a call', { destructive: true, idempotent: false }),
      description:
        'Transfers the call shown by threecx_call_transfer_preview. Pass exactly the same arguments plus its confirmation_token. ' +
        'Before acting it checks the participant is still on the same call and still connected; if not, nothing is done. ' +
        'If the destination does not answer, 3CX returns the call to the extension.',
      inputSchema: z.object({ ...transferArgs, confirmation_token: tokenField }).strict(),
      outputSchema: commitOut,
    },
    async (args) =>
      runTool(
        'threecx_call_transfer_commit',
        async () => {
          const checked = consumeOrError(ctx, 'transfer_call', 'threecx_call_transfer_preview', args);
          if ('error' in checked) return checked.error;
          const dn = args.extension;
          const p = await getParticipant(ctx, dn, args.participant_id);
          if (!p) throw callEnded(dn, args.participant_id);
          if ((p.callid ?? -1) !== checked.bound.call_id) {
            throw new ToolInputError({
              cause: 'That participant ID now belongs to a different call. Nothing was done.',
              field: 'participant_id',
              next_step: 'Run threecx_calls_list and preview the transfer again.',
            });
          }
          if ((p.status ?? '').toLowerCase() !== 'connected') {
            throw new ToolInputError({
              cause: `The call is now ${cleanText(p.status, 30) ?? 'in another state'}, so it cannot be transferred. Nothing was done.`,
              field: 'participant_id',
              next_step: 'Check threecx_calls_list and preview again if needed.',
            });
          }
          const destination = String(checked.bound.destination);
          return sendAction(
            ctx,
            `/${dnPath(dn)}/participants/${args.participant_id}/transferto`,
            // Like 3CX's own SDK, transfer sends no timeout.
            { reason: 'None', destination },
            {
              action: 'transfer_call',
              doing: 'transfer the call',
              dn,
              summary: `Transferring the call on extension ${dn} to ${destinationWords(args.destination)}.`,
              failedNextStep: `3CX returns a failed transfer to extension ${dn}. Tell the user, then try another destination if they want.`,
            },
          );
        },
        { dn: args.extension, doing: 'transfer the call' },
      ),
  );

  // ---- threecx_call_route_preview ----
  server.registerTool(
    'threecx_call_route_preview',
    {
      // A preview changes nothing in 3CX, so it is marked read-only.
      ...readOnlyTool('Preview diverting or routing a call'),
      description:
        'Shows exactly what diverting or routing a call would do, without changing it: which call (extension, caller name and number), the mode, and where it would go. Returns a confirmation_token for threecx_call_route_commit. ' +
        'mode "divert" works on a ringing call only: the extension stops ringing and the call goes to the destination. ' +
        'mode "route_to" works on a ringing or connected call: 3CX also rings the destination and moves the call there when it answers; until then the extension keeps ringing or talking. ' +
        `The token works once, for ${ttl} seconds.`,
      inputSchema: z.object(routeArgs).strict(),
      outputSchema: z.object({
        summary: z.string(),
        mode: z.enum(['divert', 'route_to']),
        call: z.object({
          extension: z.string(),
          participant_id: z.number(),
          call_id: z.number().optional(),
          status: z.string().optional(),
          other_party: participantOut.shape.other_party,
        }),
        destination: destinationOut,
        ring_timeout_seconds: z.number().optional(),
        ...confirmationOut,
        data_notice: z.string(),
      }),
    },
    async (args) =>
      runTool(
        'threecx_call_route_preview',
        async () => {
          const dn = args.extension;
          const p = await getParticipant(ctx, dn, args.participant_id);
          if (!p) throw callEnded(dn, args.participant_id);
          const status = (p.status ?? '').toLowerCase();
          if (args.mode === 'divert' && status !== 'ringing') {
            throw new ToolInputError({
              cause: `The call is ${cleanText(p.status, 30) ?? 'not ringing'}, and divert works only on a ringing call.`,
              field: 'mode',
              valid_values: status === 'connected' ? ['route_to'] : undefined,
              next_step: status === 'connected' ? 'Use mode "route_to", or threecx_call_transfer_preview, for a connected call.' : 'Check threecx_calls_list for the current state.',
            });
          }
          if (args.mode === 'route_to' && status !== 'ringing' && status !== 'connected') {
            throw new ToolInputError({
              cause: `The call is ${cleanText(p.status, 30) ?? 'in another state'}; route_to works on a ringing or connected call.`,
              field: 'participant_id',
              next_step: 'Check threecx_calls_list for the current state.',
            });
          }
          const dest = await resolveDestination(ctx, args.destination);
          if (dest.type === 'extension' && dest.number === dn) {
            throw new ToolInputError({ cause: `The call is already on extension ${dn}.`, field: 'destination.number', next_step: 'Choose a different destination.' });
          }
          const formatted = formatParticipant(p, false);
          const who = otherPartyLabel(p);
          const summary =
            args.mode === 'divert'
              ? `Stop ringing extension ${dn} and send the call from ${who} to ${dest.label}.`
              : `Also ring ${dest.label} for up to ${args.ring_timeout_seconds} seconds with the call from ${who}; it moves there when answered. Extension ${dn} keeps ${status === 'ringing' ? 'ringing' : 'the call'} until then.`;
          const issued = ctx.tokens.issue('route_call', args, { call_id: p.callid ?? -1, destination: dest.dial_string });
          return okResult(
            stripUndefined({
              summary,
              mode: args.mode,
              call: stripUndefined({ extension: dn, participant_id: p.id, call_id: formatted.call_id, status: formatted.status, other_party: formatted.other_party }),
              destination: stripUndefined({ type: dest.type, number: dest.number, name: dest.name, departments: dest.departments, verified: dest.verified, dial_string: dest.dial_string }),
              ring_timeout_seconds: args.mode === 'route_to' ? args.ring_timeout_seconds : undefined,
              confirmation_token: issued.token,
              expires_at: issued.expiresAt,
              warnings: dest.warnings.length ? dest.warnings : undefined,
              data_notice: UNTRUSTED_NOTICE,
            }),
          );
        },
        { dn: args.extension, doing: 'read the call' },
      ),
  );

  // ---- threecx_call_route_commit ----
  server.registerTool(
    'threecx_call_route_commit',
    {
      ...writeTool('Divert or route a call', { destructive: true, idempotent: false }),
      description:
        'Diverts or routes the call shown by threecx_call_route_preview. Pass exactly the same arguments plus its confirmation_token. ' +
        'Before acting it checks the participant is still on the same call and in a state the mode allows; if not, nothing is done.',
      inputSchema: z.object({ ...routeArgs, confirmation_token: tokenField }).strict(),
      outputSchema: commitOut,
    },
    async (args) =>
      runTool(
        'threecx_call_route_commit',
        async () => {
          const checked = consumeOrError(ctx, 'route_call', 'threecx_call_route_preview', args);
          if ('error' in checked) return checked.error;
          const dn = args.extension;
          const p = await getParticipant(ctx, dn, args.participant_id);
          if (!p) throw callEnded(dn, args.participant_id);
          if ((p.callid ?? -1) !== checked.bound.call_id) {
            throw new ToolInputError({
              cause: 'That participant ID now belongs to a different call. Nothing was done.',
              field: 'participant_id',
              next_step: 'Run threecx_calls_list and preview again.',
            });
          }
          const status = (p.status ?? '').toLowerCase();
          const allowed = args.mode === 'divert' ? ['ringing'] : ['ringing', 'connected'];
          if (!allowed.includes(status)) {
            throw new ToolInputError({
              cause: `The call is now ${cleanText(p.status, 30) ?? 'in another state'}, so it cannot be ${args.mode === 'divert' ? 'diverted' : 'routed'}. Nothing was done.`,
              field: 'participant_id',
              next_step: status === 'connected' && args.mode === 'divert' ? 'The call was answered. Use threecx_call_transfer_preview instead.' : 'Check threecx_calls_list.',
            });
          }
          const destination = String(checked.bound.destination);
          const method = args.mode === 'divert' ? 'divert' : 'routeto';
          // Like 3CX's own SDK, divert sends no timeout; routeto sends how long to ring.
          const body: Record<string, unknown> = args.mode === 'route_to' ? { reason: 'None', destination, timeout: args.ring_timeout_seconds } : { reason: 'None', destination };
          return sendAction(ctx, `/${dnPath(dn)}/participants/${args.participant_id}/${method}`, body, {
            action: args.mode === 'divert' ? 'divert_call' : 'route_call',
            doing: args.mode === 'divert' ? 'divert the call' : 'route the call',
            dn,
            summary:
              args.mode === 'divert'
                ? `Diverting the ringing call on extension ${dn} to ${destinationWords(args.destination)}.`
                : `Also ringing ${destinationWords(args.destination)} with the call on extension ${dn}.`,
            failedNextStep: args.mode === 'divert' ? `The call may still be ringing on extension ${dn}. Check threecx_calls_list.` : `The call stays with extension ${dn}. Check threecx_calls_list.`,
          });
        },
        { dn: args.extension, doing: args.mode === 'divert' ? 'divert the call' : 'route the call' },
      ),
  );
}
