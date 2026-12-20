// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import { dnPath } from '../client.js';
import { departmentMemberNumbers, resolveDepartment } from '../directory.js';
import { readOnlyTool } from '../lib/annotations.js';
import { okResult, responseFormatSchema, UNTRUSTED_NOTICE } from '../lib/format.js';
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
  type CcParticipant,
  type ToolContext,
} from './shared.js';

const MAX_CALLS = 100;

export function registerCallTools(server: McpServer, ctx: ToolContext): void {
  const name = 'threecx_calls_list';
  server.registerTool(
    name,
    {
      ...readOnlyTool('List active calls'),
      description:
        'Lists the calls happening right now on the extensions this API client monitors, grouped by call. Each participant has a participant_id, its extension, its status (for example Ringing or Connected) and the other party\'s name and number. ' +
        'Use it to answer "who is on the phone" or to get the participant_id needed to transfer or route a call. ' +
        'Participant IDs last only as long as the call. Limited to the configured default department unless extension, department_id or all_departments is given. ' +
        'Calls on extensions the API client does not monitor are not visible.',
      inputSchema: z
        .object({
          extension: dnSchema.optional().describe('Only calls on this extension, e.g. "101".'),
          ...departmentArgs,
          status: z
            .enum(['ringing', 'dialing', 'connected'])
            .optional()
            .describe('Only participants in this state: ringing (incoming, not answered), dialing (outgoing, not answered) or connected (talking).'),
          response_format: responseFormatSchema,
        })
        .strict(),
      outputSchema: z.object({
        calls: z.array(
          z.object({
            call_id: z.number().optional(),
            participants: z.array(participantOut),
          }),
        ),
        call_count: z.number(),
        monitored_extensions: z.number().optional().describe('How many monitored numbers were checked.'),
        department: departmentOut,
        notice: z.string().optional(),
        data_notice: z.string().optional(),
      }),
    },
    async (args) =>
      runTool(
        name,
        async () => {
          let infos: CcDnInfo[];
          let department: Awaited<ReturnType<typeof resolveDepartment>>;
          if (args.extension) {
            const info = await ctx.client.ccGet<CcDnInfo>(`/${dnPath(args.extension)}`);
            infos = info ? [{ ...info, dn: info.dn ?? args.extension }] : [];
          } else {
            const all = await ctx.client.ccGet<CcDnInfo[]>('');
            infos = Array.isArray(all) ? all : [];
            department = await resolveDepartment(ctx.client, ctx.config, args);
            if (department) {
              const members = await departmentMemberNumbers(ctx.client, department.id);
              infos = infos.filter((i) => i.dn && members.has(String(i.dn)));
            }
          }

          const detailed = args.response_format === 'detailed';
          const byCall = new Map<string, CcParticipant[]>();
          for (const info of infos) {
            for (const raw of info.participants ?? []) {
              const p = normalizeParticipant(raw);
              if (!p) continue;
              if (!p.dn && info.dn) p.dn = info.dn;
              if (args.status && (p.status ?? '').toLowerCase() !== args.status) continue;
              const key = typeof p.callid === 'number' ? `c${p.callid}` : `p${p.dn}:${p.id}`;
              const list = byCall.get(key) ?? [];
              list.push(p);
              byCall.set(key, list);
            }
          }

          const calls = [...byCall.values()].map((ps) =>
            stripUndefined({
              call_id: typeof ps[0]?.callid === 'number' ? ps[0].callid : undefined,
              participants: ps.map((p) => formatParticipant(p, detailed)),
            }),
          );
          const shown = calls.slice(0, MAX_CALLS);
          return okResult(
            stripUndefined({
              calls: shown,
              call_count: calls.length,
              monitored_extensions: args.extension ? undefined : infos.length,
              department,
              notice:
                calls.length > MAX_CALLS
                  ? `Showing ${MAX_CALLS} of ${calls.length} calls. Narrow it with extension, department_id or status.`
                  : calls.length === 0
                    ? 'No active calls on the monitored extensions.'
                    : undefined,
              data_notice: calls.length ? UNTRUSTED_NOTICE : undefined,
            }),
          );
        },
        { dn: args.extension },
      ),
  );
}
