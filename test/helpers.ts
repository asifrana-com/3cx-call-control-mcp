// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../src/config.js';
import { createHttpApp } from '../src/lib/serve-http.js';
import { setLogLevel } from '../src/lib/log.js';
import { createContext, createServer } from '../src/server.js';
import type { ToolContext } from '../src/tools/shared.js';
import { createMockPbx, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET, type MockPbx, type MockPbxOptions } from './mock/pbx.mjs';

setLogLevel('silent');

export const HTTP_TOKEN = 'test-bearer-token-0123456789abcdefghij';

export interface Harness {
  client: Client;
  pbx: MockPbx;
  ctx: ToolContext;
  call: (name: string, args?: Record<string, unknown>) => Promise<ToolResult>;
  close: () => Promise<void>;
}

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

export function mockEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    THREECX_BASE_URL: 'http://127.0.0.1:5999',
    THREECX_CLIENT_ID: MOCK_CLIENT_ID,
    THREECX_CLIENT_SECRET: MOCK_CLIENT_SECRET,
    MCP_CONFIRMATION_SECRET: 'test-confirmation-secret-123456',
    THREECX_CALL_ACTION_TIMEOUT_MS: '5000',
    ...extra,
  };
}

/** Connects an MCP client, in process, to a server wired to the mock phone system. */
export async function connect(opts: { env?: Record<string, string>; mock?: MockPbxOptions } = {}): Promise<Harness> {
  const pbx = createMockPbx(opts.mock ?? {});
  const config = loadConfig(mockEnv(opts.env));
  const ctx = createContext(config, pbx.fetch);
  const app = createHttpApp(() => createServer(ctx), { host: '127.0.0.1', port: 0, token: HTTP_TOKEN });
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
    fetch: (url, init) => {
      const req = new Request(url, init);
      req.headers.set('host', 'localhost');
      req.headers.set('authorization', `Bearer ${HTTP_TOKEN}`);
      return app.fetch(req);
    },
  });
  const client = new Client({ name: 'test-client', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(transport);
  return {
    client,
    pbx,
    ctx,
    call: async (name, args = {}) => (await client.callTool({ name, arguments: args })) as ToolResult,
    close: async () => {
      await client.close();
      await app.close();
    },
  };
}

export function structured<T = Record<string, unknown>>(result: ToolResult): T {
  if (result.isError) throw new Error(`Tool returned an error: ${result.content.map((c) => c.text).join('\n')}`);
  return result.structuredContent as T;
}

export function errorOf(result: ToolResult): { cause: string; next_step: string; field?: string; valid_values?: string[]; status?: number } {
  if (!result.isError) throw new Error(`Expected an error, got: ${JSON.stringify(result.structuredContent)}`);
  return (result.structuredContent as { error: { cause: string; next_step: string } }).error;
}
