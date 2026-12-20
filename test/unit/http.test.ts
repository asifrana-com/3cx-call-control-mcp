// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { backoffDelay, HttpError, httpRequest, NetworkError, parseRetryAfter } from '../../src/lib/http.js';

const policy = { attempts: 3, baseDelayMs: 1, maxDelayMs: 50 };

function sequence(...responses: (Response | Error)[]) {
  const calls: RequestInit[] = [];
  const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push(init ?? {});
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchImpl, calls };
}

describe('httpRequest', () => {
  it('parses JSON bodies', async () => {
    const { fetchImpl } = sequence(Response.json({ ok: 1 }));
    const res = await httpRequest({ method: 'GET', url: 'https://x.test/a', timeoutMs: 1000, fetchImpl });
    expect(res.data).toEqual({ ok: 1 });
  });

  it('retries 503 for reads, then succeeds', async () => {
    const { fetchImpl, calls } = sequence(new Response('', { status: 503 }), Response.json({ ok: 1 }));
    const res = await httpRequest({ method: 'GET', url: 'https://x.test/a', timeoutMs: 1000, retry: policy, fetchImpl });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('never retries without a retry policy (call actions)', async () => {
    const { fetchImpl, calls } = sequence(new Response('', { status: 503 }), Response.json({ ok: 1 }));
    await expect(httpRequest({ method: 'POST', url: 'https://x.test/a', timeoutMs: 1000, fetchImpl })).rejects.toBeInstanceOf(HttpError);
    expect(calls).toHaveLength(1);
  });

  it('honours Retry-After and gives up when it is longer than the policy allows', async () => {
    const { fetchImpl, calls } = sequence(new Response('', { status: 429, headers: { 'retry-after': '120' } }));
    const err = await httpRequest({ method: 'GET', url: 'https://x.test/a', timeoutMs: 1000, retry: policy, fetchImpl }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).retryAfterMs).toBe(120_000);
    expect(calls).toHaveLength(1);
  });

  it('does not retry 400-class errors', async () => {
    const { fetchImpl, calls } = sequence(Response.json({ error: { message: 'bad' } }, { status: 400 }));
    await expect(httpRequest({ method: 'GET', url: 'https://x.test/a', timeoutMs: 1000, retry: policy, fetchImpl })).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(1);
  });

  it('reports timeouts as NetworkError with timedOut', async () => {
    const fetchImpl = (_u: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    const err = await httpRequest({ method: 'POST', url: 'https://x.test/a', timeoutMs: 20, fetchImpl }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect((err as NetworkError).timedOut).toBe(true);
  });

  it('does not follow redirects', async () => {
    const { fetchImpl, calls } = sequence(new Response('', { status: 302, headers: { location: 'https://elsewhere.test' } }));
    await expect(httpRequest({ method: 'GET', url: 'https://x.test/a', timeoutMs: 1000, fetchImpl })).rejects.toMatchObject({ status: 302 });
    expect(calls[0]?.redirect).toBe('manual');
  });
});

describe('retry helpers', () => {
  it('parses Retry-After seconds and dates', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter(new Date(Date.UTC(2030, 0, 1, 0, 0, 10)).toUTCString(), Date.UTC(2030, 0, 1))).toBe(10_000);
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
  it('backs off exponentially up to the cap', () => {
    const p = { attempts: 5, baseDelayMs: 100, maxDelayMs: 500 };
    expect(backoffDelay(1, p, () => 0)).toBe(100);
    expect(backoffDelay(2, p, () => 0)).toBe(200);
    expect(backoffDelay(5, p, () => 0)).toBe(500);
  });
});
