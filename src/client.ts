// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * 3CX API client.
 *
 * - Auth: OAuth2 client credentials at POST {base}/connect/token, Bearer token valid for
 *   3600 s, refreshed 60 s early and once more on a 401.
 * - Configuration API (XAPI, OData v4) under /xapi/v1.
 * - Call Control API under /callcontrol.
 *
 * Reads are retried with backoff. Call actions (make call, transfer, divert, route) are
 * never retried: 3CX holds the request open until the call reaches a final state, and a
 * repeat could ring someone twice.
 */

import type { Config } from './config.js';
import { DEFAULT_READ_RETRY, HttpError, NetworkError, httpRequest, type FetchLike, type HttpRequest, type HttpResponse } from './lib/http.js';

export type Api = 'token' | 'xapi' | 'callcontrol';

export class ThreeCxHttpError extends HttpError {
  constructor(
    readonly api: Api,
    inner: HttpError,
  ) {
    super(inner.status, inner.data, inner.text, inner.headers, inner.retryAfterMs);
  }
}

export class ThreeCxNetworkError extends NetworkError {
  constructor(
    readonly api: Api,
    inner: NetworkError,
  ) {
    super(inner.message, inner.timedOut, inner.cause);
  }
}

export type ODataQuery = Partial<Record<'$filter' | '$select' | '$expand' | '$orderby' | '$top' | '$skip' | '$count' | '$search', string | number | boolean | undefined>>;

/** Quotes a string for an OData filter: wraps in single quotes and doubles embedded quotes. */
export function odataString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function buildQuery(query: ODataQuery | undefined): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === '') continue;
    parts.push(`${k}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/** Collection response shape of the Configuration API. */
export interface ODataList<T> {
  value: T[];
  '@odata.count'?: number;
}

type ClientConfig = Pick<Config, 'baseUrl' | 'clientId' | 'clientSecret' | 'timeoutMs' | 'callActionTimeoutMs'>;

export class ThreeCxClient {
  private token?: { value: string; expiresAt: number };
  private pendingToken?: Promise<string>;

  constructor(
    private readonly cfg: ClientConfig,
    private readonly fetchImpl?: FetchLike,
  ) {}

  get baseUrl(): string {
    return this.cfg.baseUrl;
  }

  private async fetchToken(): Promise<string> {
    const body = new URLSearchParams({
      client_id: this.cfg.clientId,
      client_secret: this.cfg.clientSecret,
      grant_type: 'client_credentials',
    });
    let res: HttpResponse;
    try {
      res = await httpRequest({
        method: 'POST',
        url: `${this.cfg.baseUrl}/connect/token`,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body,
        timeoutMs: this.cfg.timeoutMs,
        retry: DEFAULT_READ_RETRY,
        fetchImpl: this.fetchImpl,
        label: 'token',
      });
    } catch (err) {
      throw wrap('token', err);
    }
    const data = res.data as { access_token?: unknown; expires_in?: unknown } | undefined;
    if (!data || typeof data.access_token !== 'string' || !data.access_token) {
      throw new ThreeCxHttpError('token', new HttpError(502, undefined, 'Token response had no access_token', res.headers));
    }
    const lifetime = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600;
    this.token = { value: data.access_token, expiresAt: Date.now() + Math.max(30, lifetime - 60) * 1000 };
    return data.access_token;
  }

  /** Returns a valid access token, fetching one when needed. Concurrent callers share one request. */
  async accessToken(force = false): Promise<string> {
    if (!force && this.token && Date.now() < this.token.expiresAt) return this.token.value;
    if (!this.pendingToken) {
      this.pendingToken = this.fetchToken().finally(() => {
        this.pendingToken = undefined;
      });
    }
    return this.pendingToken;
  }

  private async send(api: Exclude<Api, 'token'>, req: Omit<HttpRequest, 'headers' | 'fetchImpl' | 'label'> & { headers?: Record<string, string> }): Promise<HttpResponse> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.accessToken(attempt > 0);
      try {
        return await httpRequest({
          ...req,
          headers: { Accept: 'application/json', ...req.headers, Authorization: `Bearer ${token}` },
          fetchImpl: this.fetchImpl,
          label: api,
        });
      } catch (err) {
        if (attempt === 0 && err instanceof HttpError && err.status === 401) {
          this.token = undefined;
          continue;
        }
        throw wrap(api, err);
      }
    }
    throw new ThreeCxHttpError(api, new HttpError(401, undefined, '', new Headers()));
  }

  // ---- Configuration API (XAPI) ----

  async xapiGet<T>(path: string, query?: ODataQuery): Promise<{ data: T; headers: Headers }> {
    const res = await this.send('xapi', {
      method: 'GET',
      url: `${this.cfg.baseUrl}/xapi/v1${path}${buildQuery(query)}`,
      timeoutMs: this.cfg.timeoutMs,
      retry: DEFAULT_READ_RETRY,
    });
    return { data: res.data as T, headers: res.headers };
  }

  async xapiList<T>(path: string, query?: ODataQuery): Promise<ODataList<T>> {
    const { data } = await this.xapiGet<ODataList<T>>(path, query);
    return { value: Array.isArray(data?.value) ? data.value : [], '@odata.count': data?.['@odata.count'] };
  }

  async xapiPost<T>(path: string, body: unknown): Promise<T> {
    const res = await this.send('xapi', {
      method: 'POST',
      url: `${this.cfg.baseUrl}/xapi/v1${path}`,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: this.cfg.timeoutMs,
    });
    return res.data as T;
  }

  async xapiPatch(path: string, body: unknown): Promise<void> {
    await this.send('xapi', {
      method: 'PATCH',
      url: `${this.cfg.baseUrl}/xapi/v1${path}`,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: this.cfg.timeoutMs,
    });
  }

  // ---- Call Control API ----

  async ccGet<T>(path: string): Promise<T> {
    const res = await this.send('callcontrol', {
      method: 'GET',
      url: `${this.cfg.baseUrl}/callcontrol${path}`,
      timeoutMs: this.cfg.timeoutMs,
      retry: DEFAULT_READ_RETRY,
    });
    return res.data as T;
  }

  /** A call action (makecall, transferto, divert, routeto). Never retried. */
  async ccAction<T>(path: string, body: Record<string, unknown>): Promise<{ status: number; data: T | undefined }> {
    const res = await this.send('callcontrol', {
      method: 'POST',
      url: `${this.cfg.baseUrl}/callcontrol${path}`,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      timeoutMs: this.cfg.callActionTimeoutMs,
    });
    return { status: res.status, data: res.data as T | undefined };
  }
}

function wrap(api: Api, err: unknown): unknown {
  if (err instanceof ThreeCxHttpError || err instanceof ThreeCxNetworkError) return err;
  if (err instanceof HttpError) return new ThreeCxHttpError(api, err);
  if (err instanceof NetworkError) return new ThreeCxNetworkError(api, err);
  return err;
}

/** Path segment for a DN (extension number) in the Call Control API. */
export function dnPath(dn: string): string {
  return encodeURIComponent(dn);
}
