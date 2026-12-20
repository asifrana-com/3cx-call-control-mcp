// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Structured logging to stderr (stdout is the MCP protocol channel in stdio mode).
 *
 * Only metadata is logged: tool name, duration, outcome, HTTP status. Never request or
 * response bodies, tokens, phone numbers, names or other personal data.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

let current: LogLevel = parseLevel(process.env.LOG_LEVEL);

function parseLevel(value: string | undefined): LogLevel {
  const v = (value ?? '').toLowerCase();
  return v in ORDER ? (v as LogLevel) : 'info';
}

export function setLogLevel(level: LogLevel): void {
  current = level;
}

export function getLogLevel(): LogLevel {
  return current;
}

type Field = string | number | boolean | undefined;

/** Writes one JSON line to stderr. Field values must be metadata, never payloads. */
export function log(level: Exclude<LogLevel, 'silent'>, event: string, fields: Record<string, Field> = {}): void {
  if (ORDER[level] < ORDER[current]) return;
  const line: Record<string, Field> = { ts: new Date().toISOString(), level, event };
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) line[k] = v;
  process.stderr.write(JSON.stringify(line) + '\n');
}

/**
 * Runs a tool handler and logs its name, duration and outcome.
 * `isError` results count as errors; thrown exceptions are logged and re-thrown.
 */
export async function withToolLog<T extends { isError?: boolean }>(tool: string, fn: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    const result = await fn();
    log(result.isError ? 'warn' : 'info', 'tool_call', {
      tool,
      duration_ms: Math.round(performance.now() - started),
      outcome: result.isError ? 'error' : 'ok',
    });
    return result;
  } catch (err) {
    log('error', 'tool_call', {
      tool,
      duration_ms: Math.round(performance.now() - started),
      outcome: 'exception',
      error_type: err instanceof Error ? err.name : 'unknown',
    });
    throw err;
  }
}
