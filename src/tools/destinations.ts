// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import { odataString, type ODataQuery } from '../client.js';
import {
  groupNames,
  listInDepartment,
  resolveDepartment,
  type DepartmentRef,
  type XMember,
  type XQueue,
  type XRingGroup,
} from '../directory.js';
import { readOnlyTool } from '../lib/annotations.js';
import { ToolInputError } from '../lib/errors.js';
import { cleanText, cursorSchema, decodeCursor, encodeCursor, limitSchema, okResult, responseFormatSchema } from '../lib/format.js';
import { departmentArgs, departmentOut, runTool, stripUndefined, type ToolContext } from './shared.js';

type Kind = 'queue' | 'ring_group' | 'ivr';

interface KindSpec {
  path: string;
  select: string;
  expand: (detailed: boolean) => string;
  members: (item: XQueue & XRingGroup) => XMember[] | null | undefined;
  strategy: (item: XQueue & XRingGroup) => string | null | undefined;
}

const KINDS: Record<Kind, KindSpec> = {
  queue: {
    path: '/Queues',
    select: 'Id,Number,Name,PollingStrategy',
    expand: (d) => (d ? 'Groups,Agents' : 'Groups'),
    members: (i) => i.Agents,
    strategy: (i) => i.PollingStrategy,
  },
  ring_group: {
    path: '/RingGroups',
    select: 'Id,Number,Name,RingStrategy',
    expand: (d) => (d ? 'Groups,Members' : 'Groups'),
    members: (i) => i.Members,
    strategy: (i) => i.RingStrategy,
  },
  ivr: {
    path: '/Receptionists',
    select: 'Id,Number,Name',
    expand: () => 'Groups',
    members: () => undefined,
    strategy: () => undefined,
  },
};

const destinationOut = z.object({
  kind: z.enum(['queue', 'ring_group', 'ivr']),
  number: z.string().describe('Use as destination.number with the transfer and route tools.'),
  name: z.string().optional(),
  departments: z.array(z.string()).optional(),
  strategy: z.string().optional().describe('How calls are handed out (queues and ring groups).'),
  members: z.array(z.object({ number: z.string(), name: z.string().optional() })).optional(),
});

type DestinationOut = z.infer<typeof destinationOut>;

function format(kind: Kind, item: XQueue & XRingGroup, detailed: boolean): DestinationOut {
  const spec = KINDS[kind];
  return stripUndefined({
    kind,
    number: cleanText(item.Number, 20) ?? String(item.Number),
    name: cleanText(item.Name, 80),
    departments: item.Groups ? groupNames(item.Groups) : undefined,
    strategy: detailed ? cleanText(spec.strategy(item), 40) : undefined,
    members: detailed
      ? (spec.members(item) ?? undefined)?.map((m) => stripUndefined({ number: cleanText(m.Number, 20) ?? String(m.Number), name: cleanText(m.Name, 80) }))
      : undefined,
  });
}

async function listKind(
  ctx: ToolContext,
  kind: Kind,
  department: DepartmentRef | undefined,
  search: string | undefined,
  detailed: boolean,
  page: { top: number; skip: number },
): Promise<{ items: DestinationOut[]; total?: number }> {
  const spec = KINDS[kind];
  const query: ODataQuery = { $select: spec.select, $expand: spec.expand(detailed), $orderby: 'Number' };
  const s = search ? odataString(search.toLowerCase()) : undefined;
  const extra = s ? `(contains(tolower(Name),${s}) or contains(Number,${s}))` : undefined;
  const { items, total } = await listInDepartment<XQueue & XRingGroup>(ctx.client, spec.path, query, department, extra, page);
  return { items: items.map((i) => format(kind, i, detailed)), total };
}

export function registerDestinationTools(server: McpServer, ctx: ToolContext): void {
  const name = 'threecx_destinations_list';
  server.registerTool(
    name,
    {
      ...readOnlyTool('List queues, ring groups and IVRs'),
      description:
        'Lists the places a call can be sent other than a person: call queues, ring groups and digital receptionists (IVR menus), with their numbers and departments. ' +
        'Use it to find the number for "send this to the support queue" or "the front desk ring group" before a transfer or route. ' +
        'detailed adds queue agents, ring group members and the ring strategy. ' +
        'Limited to the configured default department unless department_id or all_departments is given. With kind "all", limit applies to each kind and paging is not available; pick one kind to page.',
      inputSchema: z
        .object({
          kind: z.enum(['all', 'queue', 'ring_group', 'ivr']).default('all').describe('Which kind of destination to list.'),
          search: z.string().trim().min(1).max(80).optional().describe('Part of the name or number, e.g. "support".'),
          ...departmentArgs,
          limit: limitSchema(25, 100),
          cursor: cursorSchema,
          response_format: responseFormatSchema,
        })
        .strict(),
      outputSchema: z.object({
        destinations: z.array(destinationOut),
        department: departmentOut,
        total: z.number().optional(),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
      }),
    },
    async (args) =>
      runTool(name, async () => {
        const department = await resolveDepartment(ctx.client, ctx.config, args);
        const detailed = args.response_format === 'detailed';
        const search = args.search;

        if (args.kind === 'all') {
          if (args.cursor) {
            throw new ToolInputError({
              cause: 'Paging is only available when listing one kind of destination.',
              field: 'cursor',
              valid_values: ['queue', 'ring_group', 'ivr'],
              next_step: 'Repeat the request with kind set to queue, ring_group or ivr and the cursor, or leave cursor out.',
            });
          }
          const kinds: Kind[] = ['queue', 'ring_group', 'ivr'];
          const results = await Promise.all(kinds.map((k) => listKind(ctx, k, department, search, detailed, { top: args.limit, skip: 0 })));
          const destinations = results.flatMap((r) => r.items);
          const cut = kinds.filter((_, i) => {
            const r = results[i];
            return r !== undefined && r.total !== undefined && r.total > r.items.length;
          });
          const totals = results.map((r) => r.total);
          const total = totals.every((t) => t !== undefined) ? totals.reduce<number>((a, t) => a + (t ?? 0), 0) : undefined;
          return okResult(
            stripUndefined({
              destinations,
              department,
              total,
              notice: cut.length
                ? `Some lists were cut off at ${args.limit} (${cut.join(', ')}). List one kind with a cursor to see the rest, or narrow it with search.`
                : undefined,
            }),
          );
        }

        const filters = { kind: args.kind, search: search?.toLowerCase(), department: department?.id ?? null, detailed };
        const skip = decodeCursor(args.cursor, filters);
        const { items, total } = await listKind(ctx, args.kind, department, search, detailed, { top: args.limit, skip });
        const shown = skip + items.length;
        const more = total !== undefined ? shown < total : items.length === args.limit;
        return okResult(
          stripUndefined({
            destinations: items,
            department,
            total,
            next_cursor: more ? encodeCursor(shown, filters) : undefined,
            notice: more ? `Showing ${shown}${total !== undefined ? ` of ${total}` : ''}. Pass next_cursor to see more.` : undefined,
          }),
        );
      }),
  );
}
