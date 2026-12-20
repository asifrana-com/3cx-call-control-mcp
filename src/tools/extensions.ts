// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import { dnPath, odataString, ThreeCxHttpError } from '../client.js';
import { describe3cxError } from '../advice.js';
import { groupNames, listInDepartment, resolveDepartment, USER_SELECT, userName, type XUser } from '../directory.js';
import { readOnlyTool } from '../lib/annotations.js';
import { ToolInputError } from '../lib/errors.js';
import {
  cleanText,
  cursorSchema,
  decodeCursor,
  encodeCursor,
  limitSchema,
  okResult,
  responseFormatSchema,
  truncationNotice,
  UNTRUSTED_NOTICE,
} from '../lib/format.js';
import { HttpError, NetworkError } from '../lib/http.js';
import {
  departmentArgs,
  departmentOut,
  dnSchema,
  formatParticipant,
  normalizeParticipant,
  participantOut,
  runTool,
  stripUndefined,
  type CcDnInfo,
  type ToolContext,
} from './shared.js';

const extensionOut = z.object({
  number: z.string(),
  name: z.string().optional(),
  registered: z.boolean().optional().describe('true when at least one phone or app is signed in, so it can ring.'),
  presence: z.string().optional().describe('Status profile, e.g. Available, Away, Out of office.'),
  departments: z.array(z.string()).optional(),
  email: z.string().optional(),
  queue_status: z.string().optional().describe('LoggedIn or LoggedOut for queue calls.'),
  enabled: z.boolean().optional(),
});

function formatUser(u: XUser, detailed: boolean): z.infer<typeof extensionOut> {
  return stripUndefined({
    number: cleanText(u.Number, 20) ?? String(u.Number),
    name: userName(u),
    registered: typeof u.IsRegistered === 'boolean' ? u.IsRegistered : undefined,
    presence: cleanText(u.CurrentProfileName, 60),
    departments: u.Groups ? groupNames(u.Groups) : undefined,
    email: detailed ? cleanText(u.EmailAddress, 120) : undefined,
    queue_status: detailed ? cleanText(u.QueueStatus, 30) : undefined,
    enabled: detailed && typeof u.Enabled === 'boolean' ? u.Enabled : undefined,
  });
}

/** One OData clause per search word, each matching name, number or email. */
function searchFilter(search: string | undefined): string | undefined {
  if (!search) return undefined;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
  return words
    .map((w) => {
      const s = odataString(w);
      return `(contains(tolower(FirstName),${s}) or contains(tolower(LastName),${s}) or contains(Number,${s}) or contains(tolower(EmailAddress),${s}))`;
    })
    .join(' and ');
}

export function registerExtensionTools(server: McpServer, ctx: ToolContext): void {
  // ---- threecx_extensions_list ----
  const listName = 'threecx_extensions_list';
  const listInput = z
    .object({
      search: z.string().trim().min(1).max(80).optional().describe('Name, extension number or email to look for, e.g. "sam" or "10". Every word must match.'),
      ...departmentArgs,
      registered_only: z.boolean().default(false).describe('true to list only extensions with a phone or app signed in.'),
      limit: limitSchema(25, 100),
      cursor: cursorSchema,
      response_format: responseFormatSchema,
    })
    .strict();

  server.registerTool(
    listName,
    {
      ...readOnlyTool('List extensions (users)'),
      description:
        'Lists extensions (users) in the 3CX phone system with their number, name, whether a phone is signed in, their status profile and departments. ' +
        'Use it to find the extension number for a person, or to see who in a department is available. ' +
        'Results are limited to the configured default department unless department_id or all_departments is given. ' +
        'Sorted by extension number; pass next_cursor for more. Needs the Configuration API on the API client.',
      inputSchema: listInput,
      outputSchema: z.object({
        extensions: z.array(extensionOut),
        department: departmentOut,
        total: z.number().optional(),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
      }),
    },
    async (args) =>
      runTool(listName, async () => {
        const department = await resolveDepartment(ctx.client, ctx.config, args);
        const filters = { search: args.search?.toLowerCase(), department: department?.id ?? null, registered_only: args.registered_only };
        const skip = decodeCursor(args.cursor, filters);
        const extra = [searchFilter(args.search), args.registered_only ? 'IsRegistered eq true' : undefined].filter(Boolean).join(' and ') || undefined;
        const { items, total } = await listInDepartment<XUser>(
          ctx.client,
          '/Users',
          { $select: USER_SELECT, $expand: 'Groups', $orderby: 'Number' },
          department,
          extra,
          { top: args.limit, skip },
        );
        const detailed = args.response_format === 'detailed';
        const extensions = items.map((u) => formatUser(u, detailed));
        const shown = skip + extensions.length;
        const more = total !== undefined ? shown < total : extensions.length === args.limit;
        return okResult(
          stripUndefined({
            extensions,
            department,
            total,
            next_cursor: more ? encodeCursor(shown, filters) : undefined,
            notice: more ? truncationNotice(shown, total, 'narrow it with search or department_id.') : undefined,
          }),
        );
      }),
  );

  // ---- threecx_extension_get ----
  const getName = 'threecx_extension_get';
  server.registerTool(
    getName,
    {
      ...readOnlyTool('Get one extension with its phones and calls'),
      description:
        "Gets one extension: the person's name, status and departments, the phones and apps signed in to it (device IDs used when placing a call), and the calls it is on right now with their participant IDs. " +
        'Use it before placing a call from an extension, or to check what a person is doing on the phone. ' +
        'Phones and calls are visible only for extensions the API client monitors (set in Admin > Integrations > API).',
      inputSchema: z
        .object({
          extension: dnSchema.describe('Extension number, e.g. "101".'),
          response_format: responseFormatSchema,
        })
        .strict(),
      outputSchema: z.object({
        extension: extensionOut,
        control: z.object({
          available: z.boolean().describe('false when the API client does not monitor this extension.'),
          detail: z.string().optional(),
          devices: z
            .array(z.object({ device_id: z.string(), user_agent: z.string().optional() }))
            .optional()
            .describe('Phones and apps signed in to the extension.'),
          calls: z.array(participantOut).optional(),
        }),
        directory_detail: z.string().optional(),
        data_notice: z.string().optional(),
      }),
    },
    async (args) =>
      runTool(
        getName,
        async () => {
          const dn = args.extension;
          const detailed = args.response_format === 'detailed';
          const [userRes, ccRes] = await Promise.allSettled([
            ctx.client.xapiList<XUser>('/Users', {
              $filter: `Number eq ${odataString(dn)}`,
              $select: USER_SELECT,
              $expand: 'Groups',
              $top: 1,
            }),
            ctx.client.ccGet<CcDnInfo>(`/${dnPath(dn)}`),
          ]);

          let directoryDetail: string | undefined;
          let user: XUser | undefined;
          if (userRes.status === 'fulfilled') {
            user = userRes.value.value[0];
          } else if (userRes.reason instanceof HttpError || userRes.reason instanceof NetworkError) {
            const d = describe3cxError(userRes.reason);
            directoryDetail = `Name and status unavailable: ${d.cause} ${d.next_step}`;
          } else {
            throw userRes.reason;
          }

          const control: {
            available: boolean;
            detail?: string;
            devices?: { device_id: string; user_agent?: string }[];
            calls?: z.infer<typeof participantOut>[];
          } = { available: false };
          if (ccRes.status === 'fulfilled') {
            const info = ccRes.value ?? {};
            control.available = true;
            control.devices = (info.devices ?? [])
              .map((d) => stripUndefined({ device_id: cleanText(d.device_id, 200) ?? '', user_agent: cleanText(d.user_agent, 120) }))
              .filter((d) => d.device_id);
            control.calls = (info.participants ?? [])
              .map(normalizeParticipant)
              .filter((p): p is NonNullable<typeof p> => Boolean(p))
              .map((p) => formatParticipant(p, detailed));
          } else if (ccRes.reason instanceof ThreeCxHttpError && [403, 404].includes(ccRes.reason.status)) {
            const d = describe3cxError(ccRes.reason, { dn });
            control.detail = `${d.cause} ${d.next_step}`;
          } else {
            throw ccRes.reason;
          }

          if (!user && !control.available && userRes.status === 'fulfilled') {
            throw new ToolInputError({
              cause: `There is no extension ${dn}.`,
              field: 'extension',
              next_step: 'Find the right number with threecx_extensions_list (search by name).',
            });
          }

          return okResult(
            stripUndefined({
              extension: user ? formatUser(user, detailed) : { number: dn },
              control: stripUndefined(control),
              directory_detail: directoryDetail,
              data_notice: control.calls?.length ? UNTRUSTED_NOTICE : undefined,
            }),
          );
        },
        { dn: args.extension },
      ),
  );
}
