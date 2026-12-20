// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseFlags } from '../../src/config.js';

const base = { THREECX_BASE_URL: 'https://example.3cx.us', THREECX_CLIENT_ID: 'claude-mcp', THREECX_CLIENT_SECRET: 'secret' };

describe('loadConfig', () => {
  it('needs the three 3CX settings and names them', () => {
    const err = (() => {
      try {
        loadConfig({});
      } catch (e) {
        return e as ConfigError;
      }
    })();
    expect(err).toBeInstanceOf(ConfigError);
    expect(err!.problems.join(' ')).toMatch(/THREECX_BASE_URL.*THREECX_CLIENT_ID.*THREECX_CLIENT_SECRET/s);
  });

  it('keeps only scheme and host of the base URL and adds https', () => {
    expect(loadConfig({ ...base, THREECX_BASE_URL: 'example.3cx.us/webclient/#/people' }).baseUrl).toBe('https://example.3cx.us');
  });

  it('refuses plain http except for localhost, and URLs with credentials', () => {
    expect(() => loadConfig({ ...base, THREECX_BASE_URL: 'http://example.3cx.us' })).toThrow(/https/);
    expect(loadConfig({ ...base, THREECX_BASE_URL: 'http://127.0.0.1:5999' }).baseUrl).toBe('http://127.0.0.1:5999');
    expect(() => loadConfig({ ...base, THREECX_BASE_URL: 'https://user:pw@example.3cx.us' })).toThrow(/user name/);
  });

  it('is read-only by default; READ_ONLY wins over THREECX_ENABLE_WRITES', () => {
    expect(loadConfig(base).writesEnabled).toBe(false);
    expect(loadConfig({ ...base, THREECX_ENABLE_WRITES: 'true' }).writesEnabled).toBe(true);
    const ro = loadConfig({ ...base, THREECX_ENABLE_WRITES: 'true', READ_ONLY: 'true' });
    expect(ro.writesEnabled).toBe(false);
    expect(ro.readOnlyOverride).toBe(true);
    expect(loadConfig({ ...base, THREECX_ENABLE_WRITES: '1' }, { readOnly: true }).writesEnabled).toBe(false);
  });

  it('HTTP mode needs a long bearer token and defaults to 127.0.0.1', () => {
    expect(() => loadConfig({ ...base, MCP_HTTP: 'true' })).toThrow(/MCP_HTTP_TOKEN/);
    expect(() => loadConfig({ ...base, MCP_HTTP_TOKEN: 'short' }, { http: true })).toThrow(/MCP_HTTP_TOKEN/);
    const c = loadConfig({ ...base, MCP_HTTP_TOKEN: 'x'.repeat(32), MCP_ALLOWED_ORIGINS: 'a.example, b.example' }, { http: true });
    expect(c.http).toMatchObject({ host: '127.0.0.1', port: 3000, allowedOrigins: ['a.example', 'b.example'] });
  });

  it('validates timeouts', () => {
    expect(loadConfig(base).callActionTimeoutMs).toBe(45_000);
    expect(() => loadConfig({ ...base, THREECX_TIMEOUT_MS: '5' })).toThrow(ConfigError);
  });
});

describe('parseFlags', () => {
  it('parses known flags and rejects others', () => {
    expect(parseFlags(['--http', '--read-only'])).toMatchObject({ http: true, readOnly: true });
    expect(() => parseFlags(['--writes'])).toThrow(/Unknown option/);
  });
});
