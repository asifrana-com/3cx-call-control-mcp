// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'vitest';
import { connect, errorOf, structured, type Harness } from '../helpers.js';

const WRITES = { THREECX_ENABLE_WRITES: 'true' };
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

type Preview = { summary: string; confirmation_token: string; warnings?: string[]; destination?: { dial_string: string; verified: boolean } };
type Commit = { outcome: string; summary: string; final_status?: string };

async function preview(name: string, args: Record<string, unknown>): Promise<Preview> {
  return structured<Preview>(await h!.call(name, args));
}

describe('place a call', () => {
  const args = { from_extension: '101', to: '+1 (555) 0100', device_id: 'sip:101@10.0.0.21:5060' };

  it('previews with the exact device and number, then places the call', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_place_preview', args);
    expect(p.summary).toContain('Extension 101 (Alex Sample)');
    expect(p.summary).toContain('Yealink SIP-T54W');
    expect(p.summary).toContain('+15550100');
    expect(h.pbx.actions).toHaveLength(0);

    const c = structured<Commit>(await h.call('threecx_call_place_commit', { ...args, confirmation_token: p.confirmation_token }));
    expect(c.outcome).toBe('succeeded');
    expect(h.pbx.actions).toEqual([
      { path: '/callcontrol/101/devices/sip%3A101%4010.0.0.21%3A5060/makecall', body: { destination: '+15550100', timeout: 30 } },
    ]);
  });

  it('requires device_id when several phones are signed in, and lists them', async () => {
    h = await connect({ env: WRITES });
    const e = errorOf(await h.call('threecx_call_place_preview', { from_extension: '101', to: '102' }));
    expect(e.field).toBe('device_id');
    expect(e.valid_values).toHaveLength(2);
  });

  it('picks the only phone automatically and names an internal target', async () => {
    h = await connect({ env: WRITES });
    const p = structured<Preview & { to: { kind: string; name: string }; from: { device_id: string } }>(
      await h.call('threecx_call_place_preview', { from_extension: '102', to: '201' }),
    );
    expect(p.from.device_id).toBe('sip:102@10.0.0.22:5060');
    expect(p.to).toMatchObject({ kind: 'extension', name: 'Casey Demo' });
  });

  it('warns when the person called has no phone signed in', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_place_preview', { from_extension: '102', to: '202' });
    expect(p.warnings?.join(' ')).toMatch(/no phone signed in/);
  });

  it('refuses an extension with no phone', async () => {
    h = await connect({ env: WRITES });
    expect(errorOf(await h.call('threecx_call_place_preview', { from_extension: '202', to: '101' })).cause).toMatch(/no phone or app signed in/);
  });

  it('refuses a commit with changed arguments, a reused token or a forged token', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_place_preview', args);
    expect(errorOf(await h.call('threecx_call_place_commit', { ...args, to: '+1 555 0199', confirmation_token: p.confirmation_token })).cause).toMatch(/differ/);
    expect(structured<Commit>(await h.call('threecx_call_place_commit', { ...args, confirmation_token: p.confirmation_token })).outcome).toBe('succeeded');
    expect(errorOf(await h.call('threecx_call_place_commit', { ...args, confirmation_token: p.confirmation_token })).cause).toMatch(/already been used/);
    expect(errorOf(await h.call('threecx_call_place_commit', { ...args, confirmation_token: 'abc.def.ghi-forged' })).field).toBe('confirmation_token');
    expect(h.pbx.actions).toHaveLength(1);
  });

  it('reports pending, not failure, when 3CX does not answer in time', async () => {
    h = await connect({ env: { ...WRITES, THREECX_CALL_ACTION_TIMEOUT_MS: '5000' }, mock: { actionDelayMs: 8000 } });
    const p = await preview('threecx_call_place_preview', args);
    const r = await h.call('threecx_call_place_commit', { ...args, confirmation_token: p.confirmation_token });
    expect(r.isError).toBeFalsy();
    expect(structured<Commit>(r).outcome).toBe('pending');
  }, 15_000);

  it('turns a failed final status into an error with a next step', async () => {
    h = await connect({ env: WRITES, mock: { forceFinalStatus: 'Failed' } });
    const p = await preview('threecx_call_place_preview', args);
    const e = errorOf(await h.call('threecx_call_place_commit', { ...args, confirmation_token: p.confirmation_token }));
    expect(e.cause).toMatch(/Failed/);
  });

  it('reports accepted for a 202 with no final status', async () => {
    h = await connect({ env: WRITES, mock: { forceActionStatus: 202, forceFinalStatus: '' } });
    const p = await preview('threecx_call_place_preview', args);
    expect(structured<Commit>(await h.call('threecx_call_place_commit', { ...args, confirmation_token: p.confirmation_token })).outcome).toBe('accepted');
  });
});

describe('transfer a call', () => {
  const args = { extension: '101', participant_id: 11, destination: { type: 'ring_group', number: '700' } };

  it('previews the caller and destination, then transfers', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_transfer_preview', args);
    expect(p.summary).toContain('"Riverside Café" (+15550100)');
    expect(p.summary).toContain('ring group 700 (Riverside Reception)');
    expect(p.destination).toMatchObject({ dial_string: 'RingGroup.700.', verified: true });
    const c = structured<Commit>(await h.call('threecx_call_transfer_commit', { ...args, confirmation_token: p.confirmation_token }));
    expect(c.outcome).toBe('succeeded');
    expect(c.summary).toContain('ring group 700');
    expect(h.pbx.actions.at(-1)).toEqual({ path: '/callcontrol/101/participants/11/transferto', body: { reason: 'None', destination: 'RingGroup.700.' } });
  });

  it('supports voicemail and outside numbers', async () => {
    h = await connect({ env: WRITES });
    const vm = await preview('threecx_call_transfer_preview', { ...args, destination: { type: 'voicemail', number: '102' } });
    expect(vm.destination?.dial_string).toBe('VoiceMail.102.');
    const ext = await preview('threecx_call_transfer_preview', { ...args, destination: { type: 'external', number: '+1 555 0177' } });
    expect(ext.destination?.dial_string).toBe('External..+15550177');
  });

  it('checks the destination type against the directory', async () => {
    h = await connect({ env: WRITES });
    const e = errorOf(await h.call('threecx_call_transfer_preview', { ...args, destination: { type: 'extension', number: '800' } }));
    expect(e.field).toBe('destination.type');
    expect(e.valid_values).toEqual(['queue']);
    expect(errorOf(await h.call('threecx_call_transfer_preview', { ...args, destination: { type: 'queue', number: '899' } })).cause).toMatch(/no queue 899/);
  });

  it('only transfers connected calls and points ringing calls to route', async () => {
    h = await connect({ env: WRITES });
    const e = errorOf(await h.call('threecx_call_transfer_preview', { ...args, extension: '102', participant_id: 12 }));
    expect(e.next_step).toMatch(/threecx_call_route_preview/);
  });

  it('does nothing if the call ended between preview and commit', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_transfer_preview', args);
    h.pbx.state.dns['101']!.participants = [];
    const e = errorOf(await h.call('threecx_call_transfer_commit', { ...args, confirmation_token: p.confirmation_token }));
    expect(e.cause).toMatch(/may have ended/);
    expect(h.pbx.actions).toHaveLength(0);
  });

  it('does nothing if the participant ID now belongs to another call', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_transfer_preview', args);
    h.pbx.state.dns['101']!.participants[0]!.callid = 9999;
    expect(errorOf(await h.call('threecx_call_transfer_commit', { ...args, confirmation_token: p.confirmation_token })).cause).toMatch(/different call/);
    expect(h.pbx.actions).toHaveLength(0);
  });

  it('explains when the extension is not monitored', async () => {
    h = await connect({ env: WRITES });
    expect(errorOf(await h.call('threecx_call_transfer_preview', { ...args, extension: '301' })).next_step).toMatch(/monitors/);
  });
});

describe('divert or route a call', () => {
  const ringing = { extension: '102', participant_id: 12, destination: { type: 'extension', number: '101' } };

  it('diverts a ringing call', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_route_preview', { ...ringing, mode: 'divert' });
    expect(p.summary).toMatch(/^Stop ringing extension 102/);
    expect(p.summary).toContain('extension 101 (Alex Sample)');
    const c = structured<Commit>(await h.call('threecx_call_route_commit', { ...ringing, mode: 'divert', confirmation_token: p.confirmation_token }));
    expect(c.outcome).toBe('succeeded');
    expect(h.pbx.actions.at(-1)).toEqual({ path: '/callcontrol/102/participants/12/divert', body: { reason: 'None', destination: 'Extension.101.' } });
    expect(h.pbx.state.dns['101']!.participants.some((x) => x.callid === 5002 && x.status === 'Ringing')).toBe(true);
  });

  it('routes a call to ring somewhere else as well, with a timeout', async () => {
    h = await connect({ env: WRITES });
    const args = { ...ringing, destination: { type: 'queue', number: '800' }, mode: 'route_to', ring_timeout_seconds: 20 };
    const p = await preview('threecx_call_route_preview', args);
    expect(p.summary).toMatch(/for up to 20 seconds/);
    await h.call('threecx_call_route_commit', { ...args, confirmation_token: p.confirmation_token });
    expect(h.pbx.actions.at(-1)?.body).toEqual({ reason: 'None', destination: 'Queue.800.', timeout: 20 });
  });

  it('refuses to divert a connected call and suggests route_to', async () => {
    h = await connect({ env: WRITES });
    const e = errorOf(await h.call('threecx_call_route_preview', { extension: '101', participant_id: 11, destination: { type: 'queue', number: '800' }, mode: 'divert' }));
    expect(e.valid_values).toEqual(['route_to']);
  });

  it('refuses to divert if the call was answered after the preview', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_route_preview', { ...ringing, mode: 'divert' });
    h.pbx.state.dns['102']!.participants[0]!.status = 'Connected';
    const e = errorOf(await h.call('threecx_call_route_commit', { ...ringing, mode: 'divert', confirmation_token: p.confirmation_token }));
    expect(e.next_step).toMatch(/threecx_call_transfer_preview/);
    expect(h.pbx.actions).toHaveLength(0);
  });

  it('does not accept a transfer token for a route', async () => {
    h = await connect({ env: WRITES });
    const p = await preview('threecx_call_transfer_preview', { extension: '101', participant_id: 11, destination: { type: 'queue', number: '800' } });
    const e = errorOf(
      await h.call('threecx_call_route_commit', { extension: '101', participant_id: 11, destination: { type: 'queue', number: '800' }, mode: 'route_to', confirmation_token: p.confirmation_token }),
    );
    expect(e.cause).toMatch(/different action/);
  });
});
