// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Preview → confirmation token → commit.
 *
 * A preview tool describes exactly what will happen and returns a short-lived token.
 * The commit tool takes the same arguments plus the token, and only acts when:
 *   - the token was signed by this server (HMAC-SHA256),
 *   - it is for the same action and exactly the same arguments,
 *   - it has not expired, and
 *   - it has not been used before (single use, tracked per process).
 *
 * The token carries no secrets. It may carry "bound" values the preview resolved (for
 * example which device will ring), so the commit does exactly what the preview showed.
 * Stateless apart from the used-token list: any process sharing the secret can verify it.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface ConfirmationOptions {
  secret: string;
  /** Lifetime in milliseconds. */
  ttlMs?: number;
  now?: () => number;
}

interface Payload {
  v: 1;
  a: string;
  h: string;
  e: number;
  n: string;
  b?: Record<string, string | number | boolean>;
}

export type VerifyFailure = 'malformed' | 'bad_signature' | 'wrong_action' | 'arguments_changed' | 'expired' | 'already_used';

export type VerifyResult =
  | { ok: true; bound: Record<string, string | number | boolean>; expiresAt: number }
  | { ok: false; reason: VerifyFailure };

/** Stable JSON: object keys sorted, undefined values dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function hashArgs(args: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalJson(args)).digest('base64url');
}

export class ConfirmationTokens {
  private readonly secret: Buffer;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly used = new Map<string, number>();

  constructor(opts: ConfirmationOptions) {
    if (!opts.secret || opts.secret.length < 16) throw new Error('Confirmation secret must be at least 16 characters.');
    this.secret = Buffer.from(opts.secret, 'utf8');
    this.ttlMs = opts.ttlMs ?? 180_000;
    this.now = opts.now ?? Date.now;
  }

  static randomSecret(): string {
    return randomBytes(32).toString('base64url');
  }

  get ttlSeconds(): number {
    return Math.round(this.ttlMs / 1000);
  }

  private sign(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }

  issue(action: string, args: Record<string, unknown>, bound?: Record<string, string | number | boolean>): { token: string; expiresAt: string } {
    const payload: Payload = { v: 1, a: action, h: hashArgs(args), e: this.now() + this.ttlMs, n: randomBytes(9).toString('base64url') };
    if (bound && Object.keys(bound).length) payload.b = bound;
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return { token: `${body}.${this.sign(body)}`, expiresAt: new Date(payload.e).toISOString() };
  }

  /** Checks a token without using it up. */
  check(token: string, action: string, args: Record<string, unknown>): VerifyResult {
    const [body, sig, extra] = token.split('.');
    if (!body || !sig || extra !== undefined) return { ok: false, reason: 'malformed' };
    const expected = Buffer.from(this.sign(body));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: 'bad_signature' };
    let payload: Payload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Payload;
    } catch {
      return { ok: false, reason: 'malformed' };
    }
    if (payload.v !== 1) return { ok: false, reason: 'malformed' };
    if (payload.a !== action) return { ok: false, reason: 'wrong_action' };
    if (payload.h !== hashArgs(args)) return { ok: false, reason: 'arguments_changed' };
    if (this.now() > payload.e) return { ok: false, reason: 'expired' };
    if (this.used.has(payload.n)) return { ok: false, reason: 'already_used' };
    return { ok: true, bound: payload.b ?? {}, expiresAt: payload.e };
  }

  /** Verifies a token and marks it used. Call this immediately before acting. */
  consume(token: string, action: string, args: Record<string, unknown>): VerifyResult {
    const result = this.check(token, action, args);
    if (!result.ok) return result;
    const nonce = JSON.parse(Buffer.from(token.split('.')[0] as string, 'base64url').toString('utf8')).n as string;
    this.used.set(nonce, result.expiresAt);
    this.prune();
    return result;
  }

  private prune(): void {
    const now = this.now();
    for (const [nonce, expiresAt] of this.used) if (expiresAt < now) this.used.delete(nonce);
  }
}

/** Plain-English explanation of a failed check, with the next step. */
export function explainFailure(reason: VerifyFailure, previewTool: string): { cause: string; next_step: string } {
  const again = `Run ${previewTool} again with the same arguments and use the new confirmation_token.`;
  switch (reason) {
    case 'expired':
      return { cause: 'The confirmation token has expired.', next_step: again };
    case 'already_used':
      return { cause: 'This confirmation token has already been used.', next_step: `Nothing was done twice. ${again}` };
    case 'arguments_changed':
      return { cause: 'The arguments differ from the ones that were previewed.', next_step: `Commit with exactly the previewed arguments, or ${again.charAt(0).toLowerCase()}${again.slice(1)}` };
    case 'wrong_action':
      return { cause: 'This confirmation token was issued for a different action.', next_step: again };
    default:
      return { cause: 'The confirmation token is not valid.', next_step: again };
  }
}
