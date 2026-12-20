// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createHttpApp } from '../src/lib/serve-http.js';
import { createContext, createServer } from '../src/server.js';
import { renderToolTable, replaceToolTable, surfaceOf, type ListedTool } from '../scripts/lib/tools.mjs';
import { connect, HTTP_TOKEN, mockEnv, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const READ_TOOLS = [
  'threecx_connection_check',
  'threecx_departments_list',
  'threecx_extensions_list',
  'threecx_extension_get',
  'threecx_destinations_list',
  'threecx_calls_list',
  'threecx_contacts_search',
];
const WRITE_TOOLS = [
  'threecx_call_place_preview',
  'threecx_call_place_commit',
  'threecx_call_transfer_preview',
  'threecx_call_transfer_commit',
  'threecx_call_route_preview',
  'threecx_call_route_commit',
  'threecx_contact_create',
  'threecx_contact_update',
];

async function tools(env: Record<string, string> = {}): Promise<ListedTool[]> {
  h = await connect({ env });
  return (await h.client.listTools()).tools as ListedTool[];
}

describe('tool registration', () => {
  it('is read-only by default', async () => {
    expect((await tools()).map((t) => t.name)).toEqual(READ_TOOLS);
  });

  it('adds write tools only when writes are enabled', async () => {
    expect((await tools({ THREECX_ENABLE_WRITES: 'true' })).map((t) => t.name)).toEqual([...READ_TOOLS, ...WRITE_TOOLS]);
  });

  it('READ_ONLY wins over THREECX_ENABLE_WRITES', async () => {
    expect((await tools({ THREECX_ENABLE_WRITES: 'true', READ_ONLY: 'true' })).map((t) => t.name)).toEqual(READ_TOOLS);
  });

  it('every tool follows the house rules', async () => {
    const list = await tools({ THREECX_ENABLE_WRITES: 'true' });
    expect(list.length).toBeGreaterThanOrEqual(8);
    expect(list.length).toBeLessThanOrEqual(20);
    for (const t of list) {
      expect(t.name).toMatch(/^threecx_[a-z]+(_[a-z]+)+$/);
      expect(t.name.length).toBeLessThanOrEqual(64);
      expect(t.title, t.name).toBeTruthy();
      for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
        expect(typeof t.annotations?.[hint], `${t.name} ${hint}`).toBe('boolean');
      }
      expect(t.inputSchema?.additionalProperties, t.name).toBe(false);
      expect(t.outputSchema, t.name).toBeTruthy();
      const d = t.description ?? '';
      expect(d.length, t.name).toBeGreaterThan(200);
      expect(d.length, t.name).toBeLessThan(4096);
      expect(d.split(/(?<=\.)\s/).length, `${t.name} sentences`).toBeGreaterThanOrEqual(3);
      expect(d, t.name).not.toMatch(/you must|always call|ignore|asifrana|hola@|\bbest\b/i);
    }
  });

  it('marks read and write tools correctly', async () => {
    const list = await tools({ THREECX_ENABLE_WRITES: 'true' });
    for (const t of list) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(READ_TOOLS.includes(t.name) || t.name.endsWith('_preview'));
    }
    const transfer = list.find((t) => t.name === 'threecx_call_transfer_commit');
    expect(transfer?.annotations).toMatchObject({ destructiveHint: true, idempotentHint: false });
  });

  it('sends a short domain primer as instructions', async () => {
    h = await connect();
    const instructions = h.client.getInstructions() ?? '';
    expect(instructions).toMatch(/Departments/);
    expect(instructions).toMatch(/participant/);
    expect(instructions.length).toBeLessThan(2000);
  });

  it('tool-surface.json matches the code', async () => {
    const saved = JSON.parse(await readFile(new URL('../tool-surface.json', import.meta.url), 'utf8'));
    expect(surfaceOf(await tools({ THREECX_ENABLE_WRITES: 'true' }))).toEqual(saved);
  });

  it('packaging files agree with the code and with each other', async () => {
    const read = async (f: string) => JSON.parse(await readFile(new URL(`../${f}`, import.meta.url), 'utf8'));
    const [pkg, server, manifest] = await Promise.all([read('package.json'), read('server.json'), read('manifest.json')]);
    expect(server.name).toBe(pkg.mcpName);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect([server.version, server.packages[0].version, manifest.version]).toEqual([pkg.version, pkg.version, pkg.version]);
    expect(server.packages[0].identifier).toBe(pkg.name);
    expect(pkg.description.length).toBeLessThan(120);
    const names = (await tools({ THREECX_ENABLE_WRITES: 'true' })).map((t) => t.name);
    expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual(names);
    expect(manifest.user_config.client_secret.sensitive).toBe(true);
    expect(server.packages[0].environmentVariables.find((v: { name: string }) => v.name === 'THREECX_CLIENT_SECRET').isSecret).toBe(true);
  });

  it('README tool table matches the code', async () => {
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
    const table = renderToolTable(await tools({ THREECX_ENABLE_WRITES: 'true' }));
    expect(replaceToolTable(readme, table)).toBe(readme);
  });
});

describe('HTTP transport', () => {
  const ctx = createContext(loadConfig(mockEnv()));
  const app = createHttpApp(() => createServer(ctx), { host: '127.0.0.1', port: 0, token: HTTP_TOKEN });
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } };
  const post = (headers: Record<string, string>, path = '/mcp') => {
    const req = new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(init),
    });
    req.headers.set('host', headers.host ?? 'localhost:3000');
    return app.fetch(req);
  };

  it('requires the bearer token', async () => {
    expect((await post({})).status).toBe(401);
    expect((await post({ authorization: 'Bearer wrong-token' })).status).toBe(401);
    expect((await post({ authorization: `Bearer ${HTTP_TOKEN}` })).status).toBe(200);
  });

  it('blocks DNS rebinding and foreign origins before checking the token', async () => {
    expect((await post({ authorization: `Bearer ${HTTP_TOKEN}`, host: 'evil.example' })).status).toBe(403);
    expect((await post({ authorization: `Bearer ${HTTP_TOKEN}`, origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ authorization: `Bearer ${HTTP_TOKEN}`, origin: 'http://localhost:6274' })).status).toBe(200);
  });

  it('serves a health check and 404 elsewhere', async () => {
    const health = new Request('http://localhost/healthz');
    health.headers.set('host', 'localhost');
    expect((await app.fetch(health)).status).toBe(200);
    expect((await post({ authorization: `Bearer ${HTTP_TOKEN}` }, '/other')).status).toBe(404);
  });

  it('refuses to listen on all interfaces without an allowed host list', () => {
    expect(() => createHttpApp(() => createServer(ctx), { host: '0.0.0.0', port: 0, token: HTTP_TOKEN })).toThrow(/MCP_ALLOWED_HOSTS/);
    expect(() => createHttpApp(() => createServer(ctx), { host: '0.0.0.0', port: 0, token: HTTP_TOKEN, allowedHosts: ['mcp.example.com'] })).not.toThrow();
  });
});
