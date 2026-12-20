// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import { describe3cxError } from '../advice.js';
import { resolveDepartment } from '../directory.js';
import { readOnlyTool } from '../lib/annotations.js';
import { HttpError, NetworkError } from '../lib/http.js';
import { cleanText, okResult } from '../lib/format.js';
import { ToolInputError, toolError } from '../lib/errors.js';
import { runTool, type CcDnInfo, type ToolContext } from './shared.js';

const apiStatus = z.object({
  ok: z.boolean(),
  detail: z.string().optional(),
});

const output = z.object({
  pbx_url: z.string(),
  pbx_version: z.string().optional(),
  configuration_api: apiStatus,
  call_control_api: apiStatus.extend({
    monitored_numbers: z.array(z.string()).optional().describe('Extensions and other numbers this API client can see and control.'),
  }),
  default_department: z.object({ id: z.number(), name: z.string() }).optional(),
  default_department_problem: z.string().optional(),
  writes_enabled: z.boolean(),
  notes: z.array(z.string()),
});

function explain(err: unknown): string {
  if (err instanceof HttpError || err instanceof NetworkError) {
    const d = describe3cxError(err);
    return `${d.cause} ${d.next_step}`;
  }
  if (err instanceof ToolInputError) return `${err.details.cause} ${err.details.next_step}`;
  return 'Unexpected error.';
}

export function registerConnectionTools(server: McpServer, ctx: ToolContext): void {
  const name = 'threecx_connection_check';
  server.registerTool(
    name,
    {
      ...readOnlyTool('Check the 3CX connection'),
      description:
        'Checks that the server can sign in to the 3CX phone system and reports what it can reach: the PBX version, whether the Configuration API (directory, phonebook) and the Call Control API (live calls) answer, and which extensions the API client is allowed to control. ' +
        'Use it first when setting up, or when other tools fail with permission or connection errors. ' +
        'It also shows whether write tools (placing, transferring and routing calls, phonebook changes) are switched on and which default department is configured. ' +
        'It makes three or four light read requests and changes nothing.',
      inputSchema: z.object({}).strict(),
      outputSchema: output,
    },
    async () =>
      runTool(name, async () => {
        const { client, config } = ctx;
        try {
          await client.accessToken(true);
        } catch (err) {
          if (err instanceof HttpError || err instanceof NetworkError) return toolError(describe3cxError(err));
          throw err;
        }

        const notes: string[] = [];
        const result: z.infer<typeof output> = {
          pbx_url: config.baseUrl,
          configuration_api: { ok: false },
          call_control_api: { ok: false },
          writes_enabled: config.writesEnabled,
          notes,
        };

        const [xapi, cc] = await Promise.allSettled([
          client.xapiGet<unknown>('/Defs', { $select: 'Id' }),
          client.ccGet<CcDnInfo[]>(''),
        ]);

        if (xapi.status === 'fulfilled') {
          result.configuration_api.ok = true;
          result.pbx_version = cleanText(xapi.value.headers.get('x-3cx-version'), 40);
        } else {
          result.configuration_api.detail = explain(xapi.reason);
          notes.push('Without the Configuration API, names, departments and the phonebook are unavailable; call tools still work but cannot verify destinations.');
        }

        if (cc.status === 'fulfilled') {
          result.call_control_api.ok = true;
          const dns = (Array.isArray(cc.value) ? cc.value : [])
            .map((d) => cleanText(d.dn, 20))
            .filter((d): d is string => Boolean(d) && d !== config.clientId);
          result.call_control_api.monitored_numbers = dns.slice(0, 100);
          if (dns.length === 0) {
            notes.push('The API client can see no extensions. Add the extensions to control under Admin > Integrations > API in 3CX.');
          }
        } else {
          result.call_control_api.detail = explain(cc.reason);
        }

        if (config.defaultDepartment) {
          try {
            result.default_department = await resolveDepartment(client, config, {});
          } catch (err) {
            result.default_department_problem = explain(err);
          }
        }

        if (config.readOnlyOverride) notes.push('THREECX_ENABLE_WRITES is set, but READ_ONLY / --read-only keeps write tools off.');
        else if (!config.writesEnabled) notes.push('Write tools are off. Set THREECX_ENABLE_WRITES=true to add placing, transferring and routing calls and phonebook changes.');
        return okResult(result);
      }),
  );
}
