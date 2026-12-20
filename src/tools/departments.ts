// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import { odataString } from '../client.js';
import type { XGroup } from '../directory.js';
import { readOnlyTool } from '../lib/annotations.js';
import { cleanText, cursorSchema, decodeCursor, encodeCursor, limitSchema, okResult, responseFormatSchema, truncationNotice } from '../lib/format.js';
import { runTool, stripUndefined, type ToolContext } from './shared.js';

const input = z
  .object({
    search: z.string().trim().min(1).max(80).optional().describe('Part of the department name, e.g. "riverside". Case-insensitive.'),
    limit: limitSchema(25, 100),
    cursor: cursorSchema,
    response_format: responseFormatSchema,
  })
  .strict();

const output = z.object({
  departments: z.array(
    z.object({
      id: z.number().describe('Use as department_id in other tools.'),
      name: z.string(),
      number: z.string().optional(),
      is_default: z.boolean().optional().describe("3CX's built-in DEFAULT department."),
      is_configured_default: z.boolean().optional().describe('The department set in THREECX_DEFAULT_DEPARTMENT.'),
      has_members: z.boolean().optional(),
      time_zone_id: z.string().optional().describe('3CX time zone ID (a 3CX number, not an IANA name).'),
      language: z.string().optional(),
    }),
  ),
  total: z.number().optional(),
  next_cursor: z.string().optional(),
  notice: z.string().optional(),
});

export function registerDepartmentTools(server: McpServer, ctx: ToolContext): void {
  const name = 'threecx_departments_list';
  server.registerTool(
    name,
    {
      ...readOnlyTool('List departments (sites)'),
      description:
        "Lists the departments in the 3CX phone system. 3CX uses departments (called groups in its API) for sites, offices or business units, so a business with several locations usually has one department per location. " +
        'Use it to find the department_id that other tools accept, or to answer which sites exist. ' +
        'Filter by part of the name with search. Results are sorted by name; pass next_cursor to page through more than limit results. ' +
        'Needs the Configuration API on the API client.',
      inputSchema: input,
      outputSchema: output,
    },
    async (args) =>
      runTool(name, async () => {
        const filters = { search: args.search?.toLowerCase() };
        const skip = decodeCursor(args.cursor, filters);
        const res = await ctx.client.xapiList<XGroup>('/Groups', {
          $select: 'Id,Name,Number,IsDefault,HasMembers,TimeZoneId,Language',
          $filter: args.search ? `contains(tolower(Name),${odataString(args.search.toLowerCase())})` : undefined,
          $orderby: 'Name',
          $top: args.limit,
          $skip: skip,
          $count: true,
        });
        const configured = ctx.config.defaultDepartment?.toLowerCase();
        const detailed = args.response_format === 'detailed';
        const departments = res.value.map((g) => {
          const nameText = cleanText(g.Name, 80) ?? `Department ${g.Id}`;
          const isConfigured = configured !== undefined && (configured === String(g.Id) || configured === nameText.toLowerCase());
          return stripUndefined({
            id: g.Id,
            name: nameText,
            number: detailed ? cleanText(g.Number, 20) : undefined,
            is_default: g.IsDefault ? true : undefined,
            is_configured_default: isConfigured ? true : undefined,
            has_members: detailed && typeof g.HasMembers === 'boolean' ? g.HasMembers : undefined,
            time_zone_id: detailed ? cleanText(g.TimeZoneId, 20) : undefined,
            language: detailed ? cleanText(g.Language, 20) : undefined,
          });
        });
        const total = res['@odata.count'];
        const more = total !== undefined ? skip + departments.length < total : departments.length === args.limit;
        return okResult(
          stripUndefined({
            departments,
            total,
            next_cursor: more ? encodeCursor(skip + departments.length, filters) : undefined,
            notice: more ? truncationNotice(skip + departments.length, total, 'narrow it with search.') : undefined,
          }),
        );
      }),
  );
}
