#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Eval runner: gives Claude the server's tools (writes enabled unless a task says not),
 * runs each task in evals/tasks.json against a fresh mock 3CX phone system, and grades the
 * final answer and the write requests the mock received.
 *
 *   npm run build && ANTHROPIC_API_KEY=... npm run evals [-- --model claude-sonnet-5-5] [--task id]
 *
 * Reports pass rate, tool calls, tokens and tool errors, and writes evals/results/latest.json.
 * The API key is read by the SDK from the environment and never printed.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { grade } from './checks.mjs';

const { values: opts } = parseArgs({
  options: {
    model: { type: 'string', default: process.env.EVAL_MODEL ?? 'claude-sonnet-5-5' },
    task: { type: 'string', multiple: true },
    'max-turns': { type: 'string', default: '14' },
  },
});

if (!process.env.ANTHROPIC_API_KEY) {
  console.log('ANTHROPIC_API_KEY is not set, so the evals were not run. Set it and run `npm run evals` again.');
  process.exit(0);
}

const { default: Anthropic } = await import('@anthropic-ai/sdk');
const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
const { createMcpHandler } = await import('@modelcontextprotocol/server');
const { loadConfig } = await import('../dist/config.js');
const { createContext, createServer } = await import('../dist/server.js');
const { setLogLevel } = await import('../dist/lib/log.js');
const { createMockPbx, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } = await import('../test/mock/pbx.mjs');
setLogLevel('silent');

const SYSTEM = [
  'You help the office manager of a small healthcare group that uses a 3CX phone system.',
  'Use the tools to answer questions and to carry out requests.',
  'For this session the manager has already approved every call action and phonebook change they ask for: after a preview, commit it without asking again, unless the preview shows a problem.',
  'Reply briefly with the facts asked for.',
].join(' ');

const anthropic = new Anthropic();
const { tasks } = JSON.parse(await readFile(new URL('./tasks.json', import.meta.url), 'utf8'));
const selected = opts.task?.length ? tasks.filter((t) => opts.task.includes(t.id)) : tasks;

async function connectServer(task) {
  const pbx = createMockPbx();
  const env = {
    THREECX_BASE_URL: 'http://127.0.0.1:5999',
    THREECX_CLIENT_ID: MOCK_CLIENT_ID,
    THREECX_CLIENT_SECRET: MOCK_CLIENT_SECRET,
    THREECX_ENABLE_WRITES: task.writes === false ? 'false' : 'true',
    ...(task.env ?? {}),
  };
  const ctx = createContext(loadConfig(env), pbx.fetch);
  const handler = createMcpHandler(() => createServer(ctx));
  const client = new Client({ name: 'evals', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) }));
  return { pbx, client, close: async () => (await client.close(), await handler.close()) };
}

async function runTask(task) {
  const { pbx, client, close } = await connectServer(task);
  const stats = { tool_calls: 0, tool_errors: 0, input_tokens: 0, output_tokens: 0, turns: 0 };
  let answer = '';
  try {
    const { tools } = await client.listTools();
    const apiTools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    const messages = [{ role: 'user', content: task.prompt }];
    for (let turn = 0; turn < Number(opts['max-turns']); turn++) {
      stats.turns++;
      const res = await anthropic.messages.create({ model: opts.model, max_tokens: 2048, system: SYSTEM, tools: apiTools, messages });
      stats.input_tokens += res.usage.input_tokens;
      stats.output_tokens += res.usage.output_tokens;
      messages.push({ role: 'assistant', content: res.content });
      const uses = res.content.filter((b) => b.type === 'tool_use');
      if (res.stop_reason !== 'tool_use' || uses.length === 0) {
        answer = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        break;
      }
      const results = [];
      for (const use of uses) {
        stats.tool_calls++;
        const out = await client.callTool({ name: use.name, arguments: use.input });
        if (out.isError) stats.tool_errors++;
        results.push({ type: 'tool_result', tool_use_id: use.id, is_error: Boolean(out.isError), content: out.content.map((c) => ({ type: 'text', text: c.text ?? '' })) });
      }
      messages.push({ role: 'user', content: results });
    }
  } finally {
    await close();
  }
  const actions = pbx.actions.map((a) => ({ method: a.method ?? 'POST', path: a.path, body: a.body }));
  const problems = grade(task, { answer, actions });
  return { id: task.id, passed: problems.length === 0, problems, answer, actions, ...stats };
}

const results = [];
for (const task of selected) {
  try {
    const r = await runTask(task);
    results.push(r);
    console.log(`${r.passed ? 'PASS' : 'FAIL'} ${task.id} (${r.tool_calls} tool calls, ${r.tool_errors} tool errors)${r.passed ? '' : `\n     ${r.problems.join('\n     ')}`}`);
  } catch (err) {
    results.push({ id: task.id, passed: false, problems: [`runner error: ${err instanceof Error ? err.message : String(err)}`] });
    console.log(`FAIL ${task.id}: runner error`);
  }
}

const passed = results.filter((r) => r.passed).length;
const sum = (k) => results.reduce((a, r) => a + (r[k] ?? 0), 0);
const summary = {
  model: opts.model,
  date: new Date().toISOString(),
  passed,
  total: results.length,
  pass_rate: results.length ? Math.round((passed / results.length) * 1000) / 10 : 0,
  tool_calls: sum('tool_calls'),
  tool_errors: sum('tool_errors'),
  input_tokens: sum('input_tokens'),
  output_tokens: sum('output_tokens'),
};
console.log(`\n${passed}/${results.length} passed (${summary.pass_rate}%) with ${opts.model}. Tool calls ${summary.tool_calls}, tool errors ${summary.tool_errors}, tokens in/out ${summary.input_tokens}/${summary.output_tokens}.`);
await mkdir(new URL('./results/', import.meta.url), { recursive: true });
await writeFile(new URL('./results/latest.json', import.meta.url), JSON.stringify({ summary, results }, null, 2));
process.exit(summary.pass_rate >= 85 ? 0 : 1);
