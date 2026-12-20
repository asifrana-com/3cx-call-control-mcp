// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { canonicalJson, ConfirmationTokens, explainFailure } from '../../src/lib/preview.js';

const SECRET = 'unit-test-secret-0123456789';

describe('confirmation tokens', () => {
  it('round-trips bound values and is single use', () => {
    const tokens = new ConfirmationTokens({ secret: SECRET });
    const args = { extension: '101', participant_id: 11, destination: { type: 'queue', number: '800' } };
    const { token } = tokens.issue('transfer_call', args, { call_id: 5001, destination: 'Queue.800.' });
    const first = tokens.consume(token, 'transfer_call', { ...args });
    expect(first).toEqual({ ok: true, bound: { call_id: 5001, destination: 'Queue.800.' }, expiresAt: expect.any(Number) });
    expect(tokens.consume(token, 'transfer_call', args)).toEqual({ ok: false, reason: 'already_used' });
  });

  it('ignores key order and undefined values when comparing arguments', () => {
    const tokens = new ConfirmationTokens({ secret: SECRET });
    const { token } = tokens.issue('place_call', { a: 1, b: { c: 2, d: 3 } });
    expect(tokens.check(token, 'place_call', { b: { d: 3, c: 2 }, a: 1, e: undefined }).ok).toBe(true);
  });

  it('rejects changed arguments, another action, expiry and tampering', () => {
    let now = 1_000_000;
    const tokens = new ConfirmationTokens({ secret: SECRET, ttlMs: 60_000, now: () => now });
    const { token } = tokens.issue('route_call', { participant_id: 12 });
    expect(tokens.check(token, 'route_call', { participant_id: 13 })).toEqual({ ok: false, reason: 'arguments_changed' });
    expect(tokens.check(token, 'transfer_call', { participant_id: 12 })).toEqual({ ok: false, reason: 'wrong_action' });
    const [body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), e: now * 10 })).toString('base64url');
    expect(tokens.check(`${forged}.${sig}`, 'route_call', { participant_id: 12 })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(tokens.check('nonsense', 'route_call', {})).toEqual({ ok: false, reason: 'malformed' });
    now += 61_000;
    expect(tokens.check(token, 'route_call', { participant_id: 12 })).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects tokens signed with another secret', () => {
    const a = new ConfirmationTokens({ secret: SECRET });
    const b = new ConfirmationTokens({ secret: 'a-different-secret-987654321' });
    const { token } = a.issue('place_call', {});
    expect(b.check(token, 'place_call', {})).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('refuses short secrets', () => {
    expect(() => new ConfirmationTokens({ secret: 'short' })).toThrow();
  });

  it('explains every failure with a next step', () => {
    for (const reason of ['malformed', 'bad_signature', 'wrong_action', 'arguments_changed', 'expired', 'already_used'] as const) {
      const e = explainFailure(reason, 'threecx_call_place_preview');
      expect(e.cause.length).toBeGreaterThan(10);
      expect(e.next_step).toContain('threecx_call_place_preview');
    }
  });

  it('canonical JSON is stable', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
  });
});
