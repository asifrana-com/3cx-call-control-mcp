// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Opt-in Streamable HTTP transport for self-hosting.
 *
 * - Requires a bearer token (MCP_HTTP_TOKEN), compared in constant time.
 * - Validates Host (DNS rebinding) and Origin (browsers) before anything else.
 * - Binds to 127.0.0.1 unless told otherwise; binding wider needs an explicit host list.
 * - The client's token only unlocks this server. It is never sent to the vendor: vendor
 *   calls use the server's own credentials from its environment.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer as createNodeServer, type Server } from 'node:http';
import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
  type McpServerFactory,
} from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { log } from './log.js';

export interface HttpOptions {
  host: string;
  port: number;
  token: string;
  allowedHosts?: string[];
  allowedOrigins?: string[];
  /** Path the MCP endpoint is served on. */
  path?: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopback(host: string): boolean {
  return LOOPBACK.has(host) || host.startsWith('127.');
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** Builds the fetch-shaped app: checks, then the MCP handler. Exported for in-process tests. */
export function createHttpApp(factory: McpServerFactory, opts: HttpOptions) {
  if (!isLoopback(opts.host) && !opts.allowedHosts?.length) {
    throw new Error(
      `MCP_HTTP_HOST is ${opts.host}, which is reachable from other machines. Set MCP_ALLOWED_HOSTS to the host names clients use (for example "mcp.example.com,localhost") so DNS rebinding can be blocked.`,
    );
  }
  const allowedHosts = opts.allowedHosts?.length ? opts.allowedHosts : localhostAllowedHostnames();
  const allowedOrigins = opts.allowedOrigins?.length ? opts.allowedOrigins : localhostAllowedOrigins();
  const expected = digest(opts.token);
  const path = opts.path ?? '/mcp';

  const handler = createMcpHandler(factory, {
    onerror: (err) => log('error', 'http_handler_error', { error_type: err.name }),
    // SDK diagnostics may include request details, so only the fact is logged.
    logger: { warn: () => log('warn', 'sdk_diagnostic') },
  });

  async function fetch(request: Request): Promise<Response> {
    const rejected = hostHeaderValidationResponse(request, allowedHosts) ?? originValidationResponse(request, allowedOrigins);
    if (rejected) return rejected;

    const url = new URL(request.url);
    if (url.pathname === '/healthz') return json(200, { status: 'ok' });
    if (url.pathname !== path) return json(404, { error: 'Not found. The MCP endpoint is ' + path });

    const header = request.headers.get('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match || !timingSafeEqual(digest(match[1] as string), expected)) {
      return json(401, { error: 'Missing or wrong bearer token.' }, { 'www-authenticate': 'Bearer' });
    }
    return handler.fetch(request);
  }

  return { fetch, close: () => handler.close() };
}

/** Starts the HTTP server. Resolves once listening. */
export async function serveHttp(factory: McpServerFactory, opts: HttpOptions): Promise<Server> {
  const app = createHttpApp(factory, opts);
  const node = toNodeHandler({ fetch: app.fetch }, { onerror: (err) => log('error', 'http_adapter_error', { error_type: err.name }) });
  const server = createNodeServer((req, res) => {
    void node(req, res);
  });
  server.on('close', () => void app.close());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, () => resolve());
  });
  log('info', 'http_listening', { host: opts.host, port: opts.port, path: opts.path ?? '/mcp' });
  return server;
}
