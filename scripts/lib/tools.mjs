// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared helpers for the repo scripts: list the built server's tools, describe the tool
 * surface, render the README tool table and estimate token cost. Pure functions here are
 * also used by the tests, so the scripts and tests can never disagree.
 */

export const TOOLS_START = '<!-- TOOLS:START -->';
export const TOOLS_END = '<!-- TOOLS:END -->';

const DUMMY_ENV = {
  THREECX_BASE_URL: 'https://pbx.example.invalid',
  THREECX_CLIENT_ID: 'list-only',
  THREECX_CLIENT_SECRET: 'list-only',
  MCP_CONFIRMATION_SECRET: 'list-only-secret-0123456789',
};

/** Lists every tool (writes enabled) from the built server in dist/. Makes no network calls. */
export async function listBuiltTools({ writes = true } = {}) {
  const { loadConfig } = await import('../../dist/config.js');
  const { createContext, createServer } = await import('../../dist/server.js');
  const { setLogLevel } = await import('../../dist/lib/log.js');
  const { Client } = await import('@modelcontextprotocol/client');
  const { createMcpHandler } = await import('@modelcontextprotocol/server');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  setLogLevel('silent');
  const config = loadConfig({ ...DUMMY_ENV, THREECX_ENABLE_WRITES: writes ? 'true' : 'false' });
  const ctx = createContext(config);
  const handler = createMcpHandler(() => createServer(ctx));
  const client = new Client({ name: 'scripts', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) }),
  );
  const { tools } = await client.listTools();
  await client.close();
  await handler.close();
  return tools;
}

function isWrite(tool) {
  return tool.annotations?.readOnlyHint === false;
}

/** read, preview (write tools' first step, changes nothing) or write. */
function accessOf(tool) {
  if (tool.name.endsWith('_preview')) return 'preview';
  return isWrite(tool) ? 'write' : 'read';
}

/** The parts of the tool list that clients and users depend on. Descriptions are left out on purpose. */
export function surfaceOf(tools) {
  return tools
    .map((t) => ({
      name: t.name,
      title: t.title,
      access: accessOf(t),
      annotations: {
        readOnlyHint: t.annotations?.readOnlyHint,
        destructiveHint: t.annotations?.destructiveHint,
        idempotentHint: t.annotations?.idempotentHint,
        openWorldHint: t.annotations?.openWorldHint,
      },
      input: {
        properties: Object.keys(t.inputSchema?.properties ?? {}).sort(),
        required: [...(t.inputSchema?.required ?? [])].sort(),
        additionalProperties: t.inputSchema?.additionalProperties,
      },
      output: Object.keys(t.outputSchema?.properties ?? {}).sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function firstSentence(text) {
  const m = /^(.+?\.)(\s|$)/s.exec(text ?? '');
  return (m ? m[1] : text ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|');
}

const PREVIEWED = /_(preview|commit)$/;

/** Markdown table of the tools, in registration order. */
export function renderToolTable(tools) {
  const rows = tools.map((t) => {
    const kind = accessOf(t);
    const access =
      kind === 'read'
        ? 'Read'
        : kind === 'preview'
          ? 'Write, step 1: preview (changes nothing)'
          : PREVIEWED.test(t.name)
            ? 'Write, step 2: commit (needs the preview token)'
            : 'Write';
    return `| \`${t.name}\` | ${access} | ${firstSentence(t.description)} |`;
  });
  return ['| Tool | Type | What it does |', '|---|---|---|', ...rows].join('\n');
}

export function replaceToolTable(readme, table) {
  const start = readme.indexOf(TOOLS_START);
  const end = readme.indexOf(TOOLS_END);
  if (start === -1 || end === -1 || end < start) throw new Error(`README.md needs ${TOOLS_START} and ${TOOLS_END} markers.`);
  return `${readme.slice(0, start + TOOLS_START.length)}\n${table}\n${readme.slice(end)}`;
}

/**
 * Approximate token cost of the tool definitions as a model sees them (name, description,
 * input schema). About 4 characters per token for English and JSON; good enough to spot growth.
 */
export function tokenEstimate(tools) {
  const per = tools.map((t) => {
    const json = JSON.stringify({ name: t.name, description: t.description, input_schema: t.inputSchema });
    return { name: t.name, chars: json.length, tokens: Math.ceil(json.length / 4) };
  });
  return { per, total: per.reduce((a, p) => a + p.tokens, 0) };
}
