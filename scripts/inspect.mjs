#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Runs the MCP Inspector CLI (v2) against the built server, wired to the mock 3CX phone
 * system: tools/list with --strict schema checks, then a tools/call for every read tool and
 * every preview tool. Run `npm run build` first.
 *
 * The Inspector is not a devDependency; it runs through npx. It needs Node 22.23.4+ or
 * 24.22.1+, so on other Node versions it is run under Node 22 from npm (`-p node@22`).
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { startMockServer } from '../test/mock/server.mjs';
import { MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from '../test/mock/pbx.mjs';

const INSPECTOR = '@modelcontextprotocol/inspector@2.20.0';

if (!existsSync(new URL('../dist/index.js', import.meta.url))) {
  console.error('dist/index.js is missing. Run `npm run build` first.');
  process.exit(1);
}

function inspectorPrefix() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const supported = (major === 22 && minor >= 23) || (major === 24 && minor >= 22) || major >= 26;
  return supported ? ['-y', INSPECTOR, '--cli'] : ['-y', '-p', 'node@22', '-p', INSPECTOR, 'mcp-inspector', '--cli'];
}

function run(args) {
  return new Promise((resolve) => {
    const child = spawn('npx', [...inspectorPrefix(), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

const { server: mock, url } = await startMockServer(0);
const env = (writes) => [
  '-e', `THREECX_BASE_URL=${url}`,
  '-e', `THREECX_CLIENT_ID=${MOCK_CLIENT_ID}`,
  '-e', `THREECX_CLIENT_SECRET=${MOCK_CLIENT_SECRET}`,
  '-e', `THREECX_ENABLE_WRITES=${writes}`,
  '-e', 'LOG_LEVEL=silent',
];
const target = ['node', 'dist/index.js'];

const calls = [
  ['threecx_connection_check', {}],
  ['threecx_departments_list', {}],
  ['threecx_extensions_list', { department_id: 2 }],
  ['threecx_extension_get', { extension: '101' }],
  ['threecx_destinations_list', { response_format: 'detailed' }],
  ['threecx_calls_list', {}],
  ['threecx_contacts_search', { phone: '+1 555 0142' }],
  ['threecx_call_place_preview', { from_extension: '101', to: '+1 555 0100', device_id: 'sip:101@10.0.0.21:5060' }],
  ['threecx_call_transfer_preview', { extension: '101', participant_id: 11, destination: { type: 'queue', number: '800' } }],
  ['threecx_call_route_preview', { extension: '102', participant_id: 12, mode: 'divert', destination: { type: 'voicemail', number: '102' } }],
];

let failures = 0;
try {
  for (const writes of [false, true]) {
    const list = await run([...target, ...env(writes), '--method', 'tools/list', '--strict', '--format', 'json']);
    let names = [];
    try {
      names = JSON.parse(list.out).result.tools.map((t) => t.name);
    } catch {
      /* reported below */
    }
    const ok = list.code === 0 && names.length === (writes ? 15 : 7);
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} tools/list --strict (writes ${writes ? 'on' : 'off'}): ${names.length} tools${ok ? '' : `\n${list.err || list.out}`}`);
  }
  for (const [name, args] of calls) {
    const res = await run([...target, ...env(true), '--method', 'tools/call', '--tool-name', name, '--tool-args-json', JSON.stringify(args), '--format', 'json']);
    let isError = true;
    try {
      isError = Boolean(JSON.parse(res.out).result.isError);
    } catch {
      /* reported below */
    }
    const ok = res.code === 0 && !isError;
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} tools/call ${name}${ok ? '' : `\n${(res.err || res.out).slice(0, 2000)}`}`);
  }
} finally {
  mock.close();
}

if (failures) {
  console.error(`${failures} Inspector check(s) failed.`);
  process.exit(1);
}
console.log('All Inspector checks passed.');
