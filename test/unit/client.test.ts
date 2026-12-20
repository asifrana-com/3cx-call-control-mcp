// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { buildQuery, odataString, ThreeCxClient, ThreeCxHttpError } from '../../src/client.js';
import { createMockPbx, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from '../mock/pbx.mjs';

const cfg = { baseUrl: 'http://127.0.0.1:5999', clientId: MOCK_CLIENT_ID, clientSecret: MOCK_CLIENT_SECRET, timeoutMs: 2000, callActionTimeoutMs: 2000 };

describe('ThreeCxClient', () => {
  it('fetches one token and reuses it across concurrent requests', async () => {
    const pbx = createMockPbx();
    const client = new ThreeCxClient(cfg, pbx.fetch);
    await Promise.all([client.xapiList('/Groups'), client.xapiList('/Users'), client.ccGet('')]);
    expect(pbx.requests.filter((r) => r.path === '/connect/token')).toHaveLength(1);
  });

  it('gets a new token once after a 401', async () => {
    const pbx = createMockPbx();
    const client = new ThreeCxClient(cfg, pbx.fetch);
    await client.xapiList('/Groups');
    pbx.expireTokens();
    const res = await client.xapiList('/Groups');
    expect(res.value.length).toBe(3);
    expect(pbx.requests.filter((r) => r.path === '/connect/token')).toHaveLength(2);
  });

  it('labels errors with the API they came from', async () => {
    const client = new ThreeCxClient({ ...cfg, clientSecret: 'wrong' }, createMockPbx().fetch);
    const err = await client.xapiList('/Groups').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ThreeCxHttpError);
    expect((err as ThreeCxHttpError).api).toBe('token');
  });
});

describe('OData helpers', () => {
  it('quotes strings and encodes values', () => {
    expect(odataString("O'Brien")).toBe("'O''Brien'");
    expect(buildQuery({ $filter: "Number eq '1 0'", $top: 5, $skip: undefined })).toBe("?$filter=Number%20eq%20'1%200'&$top=5");
  });
});
