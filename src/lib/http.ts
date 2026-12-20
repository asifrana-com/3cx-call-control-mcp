// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Small fetch wrapper: timeouts, retries with exponential backoff and jitter, and
 * `Retry-After` support. Generic: nothing vendor-specific lives here.
 *
 * Retries are opt-in per request. Only pass `retry` for requests that are safe to repeat
 * (reads). Requests that change something in the outside world must never be retried.
 */

import { log } from './log.js';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface RetryPolicy {
  /** Total attempts including the first one. */
  attempts: number;
  baseDelayMs: number;
  /** Longest single wait. A `Retry-After` longer than this is not waited for; the error is returned instead. */
  maxDelayMs: number;
}

export const DEFAULT_READ_RETRY: RetryPolicy = { attempts: 3, baseDelayMs: 400, maxDelayMs: 8000 };

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
  timeoutMs: number;
  retry?: RetryPolicy;
  fetchImpl?: FetchLike;
  /** Label used in logs, e.g. "xapi" or "callcontrol". Never a URL with personal data. */
  label?: string;
}

export interface HttpResponse {
  status: number;
  headers: Headers;
  /** Parsed JSON body, or undefined when the body is empty or not JSON. */
  data: unknown;
  text: string;
}

/** The server answered with a non-2xx status. */
export class HttpError extends Error {
  override name = 'HttpError';
  constructor(
    readonly status: number,
    readonly data: unknown,
    readonly text: string,
    readonly headers: Headers,
    readonly retryAfterMs?: number,
  ) {
    super(`HTTP ${status}`);
  }
}

/** The request never got an HTTP answer: DNS, TLS, connection refused, or timeout. */
export class NetworkError extends Error {
  override name = 'NetworkError';
  constructor(
    message: string,
    readonly timedOut: boolean,
    override readonly cause?: unknown,
  ) {
    super(message);
  }
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

/** Parses a Retry-After header (delta seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.max(0, Math.round(Number(trimmed) * 1000));
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}

export function backoffDelay(attempt: number, policy: RetryPolicy, random: () => number = Math.random): number {
  const exp = policy.baseDelayMs * 2 ** (attempt - 1);
  const jitter = exp * 0.25 * random();
  return Math.min(policy.maxDelayMs, Math.round(exp + jitter));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function parseBody(text: string, contentType: string | null): unknown {
  if (!text) return undefined;
  if (contentType && !/json/i.test(contentType) && !/^[[{]/.test(text.trim())) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function httpRequest(req: HttpRequest): Promise<HttpResponse> {
  const doFetch = req.fetchImpl ?? fetch;
  const attempts = req.retry?.attempts ?? 1;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let res: Response;
    try {
      res = await doFetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: AbortSignal.timeout(req.timeoutMs),
        redirect: 'manual', // never follow redirects with credentials; a 3xx surfaces as an HttpError
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      lastError = new NetworkError(timedOut ? `No answer within ${req.timeoutMs} ms` : 'Could not connect', timedOut, err);
      if (req.retry && attempt < attempts) {
        const wait = backoffDelay(attempt, req.retry);
        log('debug', 'http_retry', { label: req.label, attempt, reason: timedOut ? 'timeout' : 'network', wait_ms: wait });
        await sleep(wait);
        continue;
      }
      throw lastError;
    }

    const text = await res.text();
    const data = parseBody(text, res.headers.get('content-type'));
    if (res.ok) {
      log('debug', 'http', { label: req.label, method: req.method, status: res.status });
      return { status: res.status, headers: res.headers, data, text };
    }

    const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
    const error = new HttpError(res.status, data, text, res.headers, retryAfterMs);
    log('debug', 'http', { label: req.label, method: req.method, status: res.status });
    if (req.retry && attempt < attempts && RETRYABLE_STATUS.has(res.status)) {
      const wait = retryAfterMs ?? backoffDelay(attempt, req.retry);
      if (wait <= req.retry.maxDelayMs) {
        log('debug', 'http_retry', { label: req.label, attempt, status: res.status, wait_ms: wait });
        await sleep(wait);
        lastError = error;
        continue;
      }
    }
    throw error;
  }
  throw lastError ?? new NetworkError('Request failed', false);
}
