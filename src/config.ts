// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Configuration from environment variables and command-line flags, validated with Zod.
 * Secrets come only from the environment and are never logged or echoed.
 */

import * as z from 'zod/v4';

const bool = z
  .string()
  .optional()
  .transform((v) => ['1', 'true', 'yes', 'on'].includes((v ?? '').trim().toLowerCase()));

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const baseUrl = z
  .string({ error: 'THREECX_BASE_URL is required, e.g. https://yourcompany.3cx.us' })
  .trim()
  .min(1, 'THREECX_BASE_URL is required, e.g. https://yourcompany.3cx.us')
  .transform((value, ctx) => {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'THREECX_BASE_URL is not a valid URL, e.g. https://yourcompany.3cx.us' });
      return z.NEVER;
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
      ctx.addIssue({ code: 'custom', message: 'THREECX_BASE_URL must use https:// (plain http is only allowed for localhost test servers).' });
      return z.NEVER;
    }
    if (url.username || url.password) {
      ctx.addIssue({ code: 'custom', message: 'THREECX_BASE_URL must not contain a user name or password.' });
      return z.NEVER;
    }
    // Keep scheme, host and port only. The 3CX APIs live at /xapi/v1, /callcontrol and /connect/token.
    return `${url.protocol}//${url.host}`;
  });

const positiveInt = (fallback: number, min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === '' ? fallback : Number(v)))
    .pipe(z.number().int().min(min).max(max));

export const envSchema = z.object({
  THREECX_BASE_URL: baseUrl,
  THREECX_CLIENT_ID: z.string({ error: 'THREECX_CLIENT_ID is required (Admin > Integrations > API).' }).trim().min(1, 'THREECX_CLIENT_ID is required (Admin > Integrations > API).'),
  THREECX_CLIENT_SECRET: z.string({ error: 'THREECX_CLIENT_SECRET is required: the API key shown once when the API client was created.' }).min(1, 'THREECX_CLIENT_SECRET is required: the API key shown once when the API client was created.'),
  THREECX_ENABLE_WRITES: bool,
  THREECX_DEFAULT_DEPARTMENT: z.string().trim().optional().transform((v) => (v ? v : undefined)),
  THREECX_TIMEOUT_MS: positiveInt(15_000, 1_000, 120_000),
  THREECX_CALL_ACTION_TIMEOUT_MS: positiveInt(45_000, 5_000, 300_000),
  READ_ONLY: bool,
  MCP_CONFIRMATION_SECRET: z.string().optional().refine((v) => v === undefined || v.length >= 16, 'MCP_CONFIRMATION_SECRET must be at least 16 characters.'),
  MCP_HTTP: bool,
  MCP_HTTP_TOKEN: z.string().optional(),
  MCP_HTTP_HOST: z.string().trim().optional().transform((v) => v || '127.0.0.1'),
  MCP_HTTP_PORT: positiveInt(3000, 1, 65_535),
  MCP_ALLOWED_HOSTS: z.string().optional(),
  MCP_ALLOWED_ORIGINS: z.string().optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).optional(),
});

export interface Config {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** Write tools are registered only when this is true (writes enabled and not read-only). */
  writesEnabled: boolean;
  /** True when READ_ONLY / --read-only forced writes off although THREECX_ENABLE_WRITES was set. */
  readOnlyOverride: boolean;
  defaultDepartment?: string;
  timeoutMs: number;
  callActionTimeoutMs: number;
  confirmationSecret?: string;
  http?: {
    host: string;
    port: number;
    token: string;
    allowedHosts?: string[];
    allowedOrigins?: string[];
  };
  logLevel?: 'debug' | 'info' | 'warn' | 'error' | 'silent';
}

export interface CliFlags {
  http: boolean;
  readOnly: boolean;
  help: boolean;
  version: boolean;
}

export function parseFlags(argv: string[]): CliFlags {
  const flags: CliFlags = { http: false, readOnly: false, help: false, version: false };
  for (const arg of argv) {
    if (arg === '--http') flags.http = true;
    else if (arg === '--read-only') flags.readOnly = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else if (arg === '--version' || arg === '-v') flags.version = true;
    else throw new ConfigError([`Unknown option: ${arg}. Run with --help to see the options.`]);
  }
  return flags;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
  constructor(readonly problems: string[]) {
    super(`Configuration problem:\n- ${problems.join('\n- ')}`);
  }
}

const list = (v: string | undefined) =>
  v
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export function loadConfig(env: Record<string, string | undefined>, flags: Partial<CliFlags> = {}): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => i.message));
  }
  const e = parsed.data;
  const readOnly = e.READ_ONLY || Boolean(flags.readOnly);
  const httpOn = e.MCP_HTTP || Boolean(flags.http);
  const config: Config = {
    baseUrl: e.THREECX_BASE_URL,
    clientId: e.THREECX_CLIENT_ID,
    clientSecret: e.THREECX_CLIENT_SECRET,
    writesEnabled: e.THREECX_ENABLE_WRITES && !readOnly,
    readOnlyOverride: e.THREECX_ENABLE_WRITES && readOnly,
    defaultDepartment: e.THREECX_DEFAULT_DEPARTMENT,
    timeoutMs: e.THREECX_TIMEOUT_MS,
    callActionTimeoutMs: e.THREECX_CALL_ACTION_TIMEOUT_MS,
    confirmationSecret: e.MCP_CONFIRMATION_SECRET,
    logLevel: e.LOG_LEVEL,
  };
  if (httpOn) {
    const token = e.MCP_HTTP_TOKEN?.trim();
    if (!token || token.length < 32) {
      throw new ConfigError([
        'HTTP mode needs MCP_HTTP_TOKEN: a random bearer token of at least 32 characters (for example from `openssl rand -base64 32`). Clients send it as "Authorization: Bearer <token>".',
      ]);
    }
    config.http = {
      host: e.MCP_HTTP_HOST,
      port: e.MCP_HTTP_PORT,
      token,
      allowedHosts: list(e.MCP_ALLOWED_HOSTS),
      allowedOrigins: list(e.MCP_ALLOWED_ORIGINS),
    };
  }
  return config;
}
