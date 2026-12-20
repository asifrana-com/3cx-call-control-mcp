#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Live smoke test against a real 3CX TEST system. Run `npm run build` first.
 *
 * Reads credentials from the environment, starts the built server over stdio with writes
 * enabled, runs every read tool and every write tool's preview. Commits only with
 * SMOKE_COMMIT=1, and only between internal test extensions.
 *
 * Required:
 *   THREECX_BASE_URL, THREECX_CLIENT_ID, THREECX_CLIENT_SECRET
 *   SMOKE_EXTENSION          monitored test extension with a phone or app signed in, e.g. 101
 *   SMOKE_TARGET_EXTENSION   second monitored test extension, e.g. 102
 * Optional:
 *   SMOKE_COMMIT=1           also commit: add + update + delete a test contact, place an
 *                            internal call, divert it to the target's voicemail
 *   SMOKE_TRANSFER=1         with SMOKE_COMMIT: wait up to 60 s for someone to answer a call on
 *                            SMOKE_EXTENSION, then transfer it to the target's voicemail
 *   SMOKE_USE_MOCK=1         run against the built-in mock instead (checks this script itself)
 *
 * It prints what 3CX actually returned for the things the docs leave open (finalstatus
 * values, destination formats, the any() filter), for research/vendors/3cx.md.
 */

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const results = [];
const observed = {};
const commit = process.env.SMOKE_COMMIT === '1';
let mock;

function record(step, status, detail = '') {
  results.push({ step, status, detail });
  console.log(`${status.padEnd(4)} ${step}${detail ? `: ${detail}` : ''}`);
}

const env = { ...process.env };
if (process.env.SMOKE_USE_MOCK === '1') {
  const { startMockServer } = await import('../test/mock/server.mjs');
  const { MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } = await import('../test/mock/pbx.mjs');
  mock = await startMockServer(0);
  Object.assign(env, {
    THREECX_BASE_URL: mock.url,
    THREECX_CLIENT_ID: MOCK_CLIENT_ID,
    THREECX_CLIENT_SECRET: MOCK_CLIENT_SECRET,
    SMOKE_EXTENSION: env.SMOKE_EXTENSION ?? '101',
    SMOKE_TARGET_EXTENSION: env.SMOKE_TARGET_EXTENSION ?? '102',
  });
  console.log(`Using the mock phone system at ${mock.url}`);
}

const missing = ['THREECX_BASE_URL', 'THREECX_CLIENT_ID', 'THREECX_CLIENT_SECRET', 'SMOKE_EXTENSION', 'SMOKE_TARGET_EXTENSION'].filter((k) => !env[k]);
if (missing.length) {
  console.error(`Missing: ${missing.join(', ')}. See the header of scripts/smoke.mjs.`);
  process.exit(2);
}
const from = env.SMOKE_EXTENSION;
const to = env.SMOKE_TARGET_EXTENSION;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/index.js'],
  env: Object.fromEntries(
    Object.entries({ ...env, THREECX_ENABLE_WRITES: 'true', READ_ONLY: '', LOG_LEVEL: 'warn' }).filter(([, v]) => typeof v === 'string'),
  ),
  stderr: 'inherit',
});
const client = new Client({ name: 'smoke', version: '0.0.0' }, { versionNegotiation: { mode: 'auto' } });
await client.connect(transport);

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.map((c) => c.text).join('\n') ?? '';
  return { ok: !res.isError, data: res.structuredContent ?? {}, text };
}

async function step(label, name, args, check = () => true) {
  try {
    const r = await call(name, args);
    if (!r.ok) {
      record(label, 'FAIL', r.text.slice(0, 400));
      return undefined;
    }
    const verdict = check(r.data);
    if (verdict === true) record(label, 'ok');
    else record(label, 'FAIL', String(verdict));
    return r.data;
  } catch (err) {
    record(label, 'FAIL', err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // ---- Reads ----
  const conn = await step('connection_check', 'threecx_connection_check', {}, (d) =>
    d.configuration_api?.ok && d.call_control_api?.ok ? true : `configuration_api ${d.configuration_api?.ok}, call_control_api ${d.call_control_api?.ok}`,
  );
  if (conn) {
    observed.pbx_version = conn.pbx_version;
    observed.monitored = conn.call_control_api?.monitored_numbers;
  }
  const depts = await step('departments_list', 'threecx_departments_list', {}, (d) => (d.departments?.length ? true : 'no departments'));
  const deptId = depts?.departments?.find((d) => !d.is_default)?.id ?? depts?.departments?.[0]?.id;
  await step('extensions_list (all)', 'threecx_extensions_list', { all_departments: true, limit: 5 }, (d) => (d.extensions?.length ? true : 'no extensions'));
  if (deptId !== undefined) {
    const scoped = await step(`extensions_list (department ${deptId}, any() filter)`, 'threecx_extensions_list', { department_id: deptId, limit: 5 });
    if (scoped) observed.department_filter = 'answered (server-side any() or member-list fallback)';
  }
  const ext = await step(`extension_get ${from}`, 'threecx_extension_get', { extension: from }, (d) =>
    d.control?.available ? (d.control.devices?.length ? true : 'no phone signed in') : `not monitored: ${d.control?.detail}`,
  );
  const deviceId = ext?.control?.devices?.[0]?.device_id;
  await step('destinations_list', 'threecx_destinations_list', { all_departments: true, response_format: 'detailed', limit: 5 });
  const calls = await step('calls_list', 'threecx_calls_list', { all_departments: true, response_format: 'detailed' });
  observed.statuses = [...new Set((calls?.calls ?? []).flatMap((c) => c.participants.map((p) => p.status)))];
  await step('contacts_search', 'threecx_contacts_search', { limit: 5 });

  // ---- Previews ----
  const placeArgs = { from_extension: from, to, ...(deviceId ? { device_id: deviceId } : {}) };
  const place = await step(`call_place_preview ${from} -> ${to}`, 'threecx_call_place_preview', placeArgs);
  if (place) console.log(`     ${place.summary}`);
  const connected = calls?.calls?.flatMap((c) => c.participants).find((p) => p.status?.toLowerCase() === 'connected');
  if (connected) {
    const p = await step('call_transfer_preview (existing call)', 'threecx_call_transfer_preview', {
      extension: connected.extension,
      participant_id: connected.participant_id,
      destination: { type: 'voicemail', number: to },
    });
    if (p) console.log(`     ${p.summary}`);
  } else {
    record('call_transfer_preview', 'skip', 'no connected call on a monitored extension right now');
  }

  // ---- Commits (test system only) ----
  if (!commit) {
    record('commits', 'skip', 'set SMOKE_COMMIT=1 on a test system to commit');
  } else {
    const suffix = String(Date.now()).slice(-4);
    const created = await step('contact_create', 'threecx_contact_create', {
      first_name: 'Smoke',
      last_name: `Test ${suffix}`,
      company: 'Example Test Co',
      mobile: `+1 555 01${suffix.slice(-2)}`,
      allow_duplicate: true,
    });
    const contactId = created?.contact?.id;
    if (contactId > 0) {
      await step('contact_update', 'threecx_contact_update', { contact_id: contactId, title: 'Smoke test, safe to delete' }, (d) => (d.changed?.length === 1 ? true : 'nothing changed'));
      // Clean up with a direct API call (the server has no delete tool on purpose).
      try {
        const { ThreeCxClient } = await import('../dist/client.js');
        const { loadConfig } = await import('../dist/config.js');
        const cfg = loadConfig(env);
        const api = new ThreeCxClient(cfg);
        const res = await fetch(`${cfg.baseUrl}/xapi/v1/Contacts(${contactId})`, { method: 'DELETE', headers: { Authorization: `Bearer ${await api.accessToken()}` } });
        record('contact cleanup', res.ok || res.status === 404 ? 'ok' : 'FAIL', `HTTP ${res.status}${res.ok ? '' : `; delete contact ${contactId} by hand`}`);
      } catch {
        record('contact cleanup', 'FAIL', `delete contact ${contactId} by hand`);
      }
    }

    if (place) {
      const fresh = await step('call_place_preview (fresh)', 'threecx_call_place_preview', placeArgs);
      const placed = fresh && (await step('call_place_commit', 'threecx_call_place_commit', { ...placeArgs, confirmation_token: fresh.confirmation_token }));
      observed.makecall = placed && { outcome: placed.outcome, final_status: placed.final_status };
      // Find the call ringing on the target and divert it to the target's voicemail.
      let ringing;
      for (let i = 0; i < 20 && !ringing; i++) {
        const c = await call('threecx_calls_list', { extension: to, status: 'ringing' });
        ringing = c.data.calls?.[0]?.participants?.[0];
        if (!ringing) await sleep(1000);
      }
      if (!ringing) {
        record('call_route_preview (divert)', 'skip', `no ringing call appeared on ${to}`);
      } else {
        const routeArgs = { extension: to, participant_id: ringing.participant_id, mode: 'divert', destination: { type: 'voicemail', number: to } };
        const rp = await step('call_route_preview (divert)', 'threecx_call_route_preview', routeArgs);
        const rc = rp && (await step('call_route_commit (divert)', 'threecx_call_route_commit', { ...routeArgs, confirmation_token: rp.confirmation_token }));
        observed.divert = rc && { outcome: rc.outcome, final_status: rc.final_status, dial_string: rp.destination?.dial_string };
      }
    }

    if (process.env.SMOKE_TRANSFER === '1') {
      console.log(`Waiting up to 60 s for a connected call on ${from} (answer one to test transfer)...`);
      let live;
      for (let i = 0; i < 60 && !live; i++) {
        const c = await call('threecx_calls_list', { extension: from, status: 'connected' });
        live = c.data.calls?.[0]?.participants?.[0];
        if (!live) await sleep(1000);
      }
      if (!live) {
        record('call_transfer_commit', 'skip', `no connected call on ${from}`);
      } else {
        const args = { extension: from, participant_id: live.participant_id, destination: { type: 'voicemail', number: to } };
        const tp = await step('call_transfer_preview', 'threecx_call_transfer_preview', args);
        const tc = tp && (await step('call_transfer_commit', 'threecx_call_transfer_commit', { ...args, confirmation_token: tp.confirmation_token }));
        observed.transfer = tc && { outcome: tc.outcome, final_status: tc.final_status };
      }
    }
  }
} finally {
  await client.close().catch(() => {});
  mock?.server.close();
}

console.log('\nObserved (for research/vendors/3cx.md):');
console.log(JSON.stringify(observed, null, 2));
const failed = results.filter((r) => r.status === 'FAIL');
console.log(`\n${results.length - failed.length} of ${results.length} steps ok or skipped; ${failed.length} failed.`);
process.exit(failed.length ? 1 : 0);
