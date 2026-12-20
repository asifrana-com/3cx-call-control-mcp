#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { ConfigError, loadConfig, parseFlags } from './config.js';
import { log, setLogLevel } from './lib/log.js';
import { serveHttp } from './lib/serve-http.js';
import { createContext, createServer, SERVER_NAME, SERVER_VERSION } from './server.js';

const HELP = `${SERVER_NAME} ${SERVER_VERSION}
MCP server for the 3CX phone system: place, transfer and route calls, and keep the phonebook up to date.

Usage: ${SERVER_NAME} [--http] [--read-only] [--help] [--version]

Required environment:
  THREECX_BASE_URL         https address of the 3CX system, e.g. https://yourcompany.3cx.us
  THREECX_CLIENT_ID        API client ID (Admin > Integrations > API)
  THREECX_CLIENT_SECRET    API key shown when the API client was created

Optional:
  THREECX_ENABLE_WRITES=true      add the tools that place, transfer and route calls and edit the phonebook
  READ_ONLY=true / --read-only    never add write tools (wins over THREECX_ENABLE_WRITES)
  THREECX_DEFAULT_DEPARTMENT      department (site) name or ID used when a request names none
  THREECX_TIMEOUT_MS              read timeout (default 15000)
  THREECX_CALL_ACTION_TIMEOUT_MS  how long to wait for a call action (default 45000)
  MCP_HTTP=true / --http          serve Streamable HTTP instead of stdio
  MCP_HTTP_TOKEN                  bearer token clients must send in HTTP mode (32+ characters)
  MCP_HTTP_HOST, MCP_HTTP_PORT    listen address (default 127.0.0.1:3000)
  MCP_ALLOWED_HOSTS, MCP_ALLOWED_ORIGINS  comma-separated lists for HTTP mode
  LOG_LEVEL                       debug, info (default), warn, error or silent
`;

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(HELP);
    return;
  }
  if (flags.version) {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }
  const config = loadConfig(process.env, flags);
  if (config.logLevel) setLogLevel(config.logLevel);

  // One context per process: the 3CX token cache and used confirmation tokens are shared.
  const ctx = createContext(config);
  const factory = () => createServer(ctx);

  if (config.http) {
    const server = await serveHttp(factory, { ...config.http });
    const stop = () => server.close(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } else {
    const handle = serveStdio(factory, { onerror: (err) => log('error', 'stdio_error', { error_type: err.name }) });
    const stop = () => void handle.close().finally(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }
  log('info', 'server_started', {
    name: SERVER_NAME,
    version: SERVER_VERSION,
    transport: config.http ? 'http' : 'stdio',
    writes_enabled: config.writesEnabled,
  });
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) {
    process.stderr.write(`${err.message}\n\nRun with --help to see all settings.\n`);
  } else {
    process.stderr.write(`Failed to start: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  }
  process.exit(1);
});
