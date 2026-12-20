// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { describe3cxError, vendorMessage } from '../../src/advice.js';
import { ThreeCxHttpError, ThreeCxNetworkError } from '../../src/client.js';
import { HttpError, NetworkError } from '../../src/lib/http.js';

const http = (api: 'token' | 'xapi' | 'callcontrol', status: number, data?: unknown, retryAfterMs?: number) =>
  new ThreeCxHttpError(api, new HttpError(status, data, data ? JSON.stringify(data) : '', new Headers(), retryAfterMs));

describe('describe3cxError', () => {
  it('explains rejected credentials at the token endpoint', () => {
    const d = describe3cxError(http('token', 400, { error: 'invalid_client' }));
    expect(d.cause).toMatch(/client ID or key/);
    expect(d.next_step).toMatch(/THREECX_CLIENT_SECRET/);
  });

  it('tells how to add a monitored extension on a Call Control 403', () => {
    const d = describe3cxError(http('callcontrol', 403), { dn: '301' });
    expect(d.next_step).toMatch(/extension 301/);
    expect(d.next_step).toMatch(/Call Control API/);
  });

  it('explains a Configuration API 403 as a role problem', () => {
    expect(describe3cxError(http('xapi', 403)).next_step).toMatch(/Configuration API/);
  });

  it('suggests the call may have ended on a Call Control 404', () => {
    expect(describe3cxError(http('callcontrol', 404)).next_step).toMatch(/threecx_calls_list/);
  });

  it('passes on Retry-After for 429', () => {
    expect(describe3cxError(http('xapi', 429, undefined, 7000)).retry_after_seconds).toBe(7);
  });

  it('warns that a timed-out call action may still complete', () => {
    const err = new ThreeCxNetworkError('callcontrol', new NetworkError('No answer', true));
    expect(describe3cxError(err, { doing: 'transfer the call' }).cause).toMatch(/may still be in progress/);
  });

  it('maps XAPI warning codes to words and keeps the field', () => {
    expect(vendorMessage({ error: { message: 'x', details: [{ target: 'Email', message: 'WARNINGS.XAPI.DUPLICATE' }] } }, '')).toEqual({
      message: 'a record with this value already exists',
      field: 'Email',
    });
    expect(vendorMessage({ reasontext: 'Participant is not connected\u0007' }, '').message).toBe('Participant is not connected');
  });
});
