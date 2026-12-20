// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Tool errors the model can recover from: `isError: true` results that name the cause,
 * the field at fault, valid values and a next step. Never a bare "Bad Request".
 *
 * Vendor-specific wording lives in the server's own advice module; this file stays generic.
 */

import { HttpError, NetworkError } from './http.js';

export interface ErrorDetails {
  /** What went wrong, in plain English. */
  cause: string;
  /** What to do next. */
  next_step: string;
  /** The input field at fault, when there is one. */
  field?: string;
  /** Valid values for that field, when the list is short. */
  valid_values?: string[];
  /** Upstream HTTP status, when the vendor answered. */
  status?: number;
  /** Seconds to wait before retrying, when the vendor said so. */
  retry_after_seconds?: number;
}

/** Thrown inside tool handlers for problems the caller can fix (bad input, wrong state). */
export class ToolInputError extends Error {
  override name = 'ToolInputError';
  constructor(readonly details: ErrorDetails) {
    super(details.cause);
  }
}

export interface ToolErrorResult {
  [key: string]: unknown;
  isError: true;
  content: { type: 'text'; text: string }[];
  structuredContent: { error: ErrorDetails };
}

export function toolError(details: ErrorDetails): ToolErrorResult {
  const lines = [`Error: ${details.cause}`];
  if (details.field) lines.push(`Field: ${details.field}`);
  if (details.valid_values?.length) lines.push(`Valid values: ${details.valid_values.join(', ')}`);
  if (details.retry_after_seconds !== undefined) lines.push(`Retry after: ${details.retry_after_seconds} s`);
  lines.push(`Next step: ${details.next_step}`);
  return {
    isError: true,
    content: [{ type: 'text', text: lines.join('\n') }],
    structuredContent: { error: details },
  };
}

/** Generic advice by HTTP status. Vendor code can override any of it. */
export function genericStatusAdvice(status: number, vendor: string): ErrorDetails {
  if (status === 401)
    return { status, cause: `${vendor} rejected the credentials.`, next_step: 'Check the API credentials in the server configuration.' };
  if (status === 403)
    return { status, cause: `${vendor} refused access to this resource.`, next_step: 'Check the permissions of the API credentials.' };
  if (status === 404) return { status, cause: `${vendor} could not find the requested item.`, next_step: 'Check the ID or number and try again.' };
  if (status === 409) return { status, cause: `${vendor} reported a conflict with the current state.`, next_step: 'Re-read the current state and try again.' };
  if (status === 422 || status === 400)
    return { status, cause: `${vendor} could not process the request.`, next_step: 'Check the arguments against the tool description.' };
  if (status === 429)
    return { status, cause: `${vendor} is rate-limiting requests.`, next_step: 'Wait a moment, then try again with fewer requests.' };
  if (status >= 500) return { status, cause: `${vendor} had an internal error (HTTP ${status}).`, next_step: 'Try again in a minute. If it keeps happening, check the system status.' };
  if (status >= 300 && status < 400)
    return { status, cause: `${vendor} answered with a redirect (HTTP ${status}).`, next_step: 'Check the base URL: use the exact https address, without a path.' };
  return { status, cause: `${vendor} answered with HTTP ${status}.`, next_step: 'Check the arguments and try again.' };
}

/** Converts anything thrown inside a tool into a recoverable tool error. */
export function errorToResult(
  err: unknown,
  describe: (err: HttpError | NetworkError) => ErrorDetails,
): ToolErrorResult {
  if (err instanceof ToolInputError) return toolError(err.details);
  if (err instanceof HttpError || err instanceof NetworkError) return toolError(describe(err));
  return toolError({
    cause: 'The server hit an unexpected problem while handling this request.',
    next_step: 'Try again. If it keeps failing, report it with the steps to reproduce (the server log has details).',
  });
}
