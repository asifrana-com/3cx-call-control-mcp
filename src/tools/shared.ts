// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import type { ThreeCxClient } from '../client.js';
import type { Config } from '../config.js';
import { describe3cxError, type AdviceContext } from '../advice.js';
import { errorToResult, type ToolErrorResult } from '../lib/errors.js';
import { withToolLog } from '../lib/log.js';
import type { ConfirmationTokens } from '../lib/preview.js';
import { cleanText } from '../lib/format.js';

export interface ToolContext {
  client: ThreeCxClient;
  config: Config;
  tokens: ConfirmationTokens;
}

type Result = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

/** Runs a tool body with logging, turning any failure into a recoverable tool error. */
export async function runTool<R extends Result>(tool: string, body: () => Promise<R>, advice?: AdviceContext): Promise<R | ToolErrorResult> {
  return withToolLog<R | ToolErrorResult>(tool, async () => {
    try {
      return await body();
    } catch (err) {
      return errorToResult(err, (e) => describe3cxError(e, advice));
    }
  });
}

// ---- Shared input schemas ----

/** An extension or other internal number (DN). */
export const dnSchema = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z*#]{1,20}$/, 'Use the internal number only, e.g. "101".');

export const departmentArgs = {
  department_id: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Department (site) ID from threecx_departments_list. Leave out to use the configured default department, or all departments if none is set.'),
  all_departments: z
    .boolean()
    .default(false)
    .describe('true to ignore the configured default department and include every department.'),
};

export const departmentOut = z.object({ id: z.number(), name: z.string() }).optional();

// ---- Call Control API shapes ----

export interface CcParticipant {
  id: number;
  status?: string | null;
  dn?: string | null;
  party_caller_name?: string | null;
  party_dn?: string | null;
  party_caller_id?: string | null;
  party_did?: string | null;
  device_id?: string | null;
  party_dn_type?: string | null;
  direct_control?: boolean | null;
  originated_by_dn?: string | null;
  referred_by_dn?: string | null;
  callid?: number | null;
  legid?: number | null;
}

export interface CcDevice {
  dn?: string | null;
  device_id?: string | null;
  user_agent?: string | null;
}

export interface CcDnInfo {
  dn?: string | null;
  type?: string | null;
  devices?: CcDevice[] | null;
  participants?: CcParticipant[] | null;
}

/** The Call Control API uses snake_case; the same objects in XAPI are PascalCase. Accept both. */
export function normalizeParticipant(raw: unknown): CcParticipant | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const get = (...keys: string[]) => {
    for (const k of keys) if (src[k] !== undefined) return src[k];
    return undefined;
  };
  const id = Number(get('id', 'Id'));
  if (!Number.isFinite(id)) return undefined;
  return {
    id,
    status: get('status', 'Status') as string | undefined,
    dn: get('dn', 'DN', 'Dn') as string | undefined,
    party_caller_name: get('party_caller_name', 'PartyCallerName') as string | undefined,
    party_dn: get('party_dn', 'PartyDn') as string | undefined,
    party_caller_id: get('party_caller_id', 'PartyCallerId') as string | undefined,
    party_did: get('party_did', 'PartyDid') as string | undefined,
    device_id: get('device_id', 'DeviceId') as string | undefined,
    party_dn_type: get('party_dn_type', 'PartyDnType') as string | undefined,
    direct_control: get('direct_control', 'DirectControl') as boolean | undefined,
    originated_by_dn: get('originated_by_dn', 'OriginatedByDn') as string | undefined,
    referred_by_dn: get('referred_by_dn', 'ReferredByDn') as string | undefined,
    callid: get('callid', 'CallId') as number | undefined,
    legid: get('legid', 'LegId') as number | undefined,
  };
}

export const participantOut = z.object({
  participant_id: z.number().describe('Use with the transfer and route tools while this call lasts.'),
  extension: z.string().optional(),
  status: z.string().optional().describe('As reported by 3CX, e.g. Ringing, Dialing or Connected.'),
  call_id: z.number().optional(),
  other_party: z
    .object({
      name: z.string().optional(),
      number: z.string().optional(),
      internal_number: z.string().optional(),
      type: z.string().optional(),
    })
    .optional(),
  did: z.string().optional(),
  device_id: z.string().optional(),
  direct_control: z.boolean().optional(),
  originated_by: z.string().optional(),
  referred_by: z.string().optional(),
});

export type ParticipantOut = z.infer<typeof participantOut>;

export function formatParticipant(p: CcParticipant, detailed: boolean): ParticipantOut {
  const other = {
    name: cleanText(p.party_caller_name, 80),
    number: cleanText(p.party_caller_id, 40),
    internal_number: cleanText(p.party_dn, 20),
    type: detailed ? cleanText(p.party_dn_type, 40) : undefined,
  };
  const out: ParticipantOut = {
    participant_id: p.id,
    extension: cleanText(p.dn, 20),
    status: cleanText(p.status, 30),
    call_id: typeof p.callid === 'number' ? p.callid : undefined,
    other_party: Object.values(other).some((v) => v !== undefined) ? stripUndefined(other) : undefined,
  };
  if (detailed) {
    out.did = cleanText(p.party_did, 40);
    out.device_id = cleanText(p.device_id, 200);
    out.direct_control = typeof p.direct_control === 'boolean' ? p.direct_control : undefined;
    out.originated_by = cleanText(p.originated_by_dn, 20);
    out.referred_by = cleanText(p.referred_by_dn, 20);
  }
  return stripUndefined(out);
}

export function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  for (const k of Object.keys(obj)) if (obj[k] === undefined) delete obj[k];
  return obj;
}

/** Removes formatting from a phone number: keeps digits, *, # and a leading +. */
export function normalizeDialString(value: string): string {
  const trimmed = value.trim();
  const plus = trimmed.startsWith('+') ? '+' : '';
  return plus + trimmed.replace(/[^0-9*#]/g, '');
}

export function digitsOf(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

/** Two phone numbers match when their digits are equal, or one ends with the other (7+ digits, to allow for country codes). */
export function phonesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = digitsOf(a);
  const y = digitsOf(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 7 && y.length >= 7) return x.endsWith(y) || y.endsWith(x);
  return false;
}
