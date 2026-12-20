// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Plain-English recovery advice for 3CX API errors.
 */

import { ThreeCxHttpError, ThreeCxNetworkError, type Api } from './client.js';
import { genericStatusAdvice, type ErrorDetails } from './lib/errors.js';
import { HttpError, NetworkError } from './lib/http.js';
import { cleanText } from './lib/format.js';

export interface AdviceContext {
  /** The extension or other DN the request was about, if any. */
  dn?: string;
  /** Short description of what was being done, e.g. "transfer the call". */
  doing?: string;
}

const XAPI_CODES: Record<string, string> = {
  DUPLICATE: 'a record with this value already exists',
  ALREADY_IN_USE: 'this value is already in use',
  REQUIRED: 'a required value is missing',
  INVALID: 'a value is not valid',
  NOT_FOUND: 'the item was not found',
};

/** Pulls 3CX's own explanation out of an error body, cleaned of control characters. */
export function vendorMessage(data: unknown, text: string): { message?: string; field?: string } {
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    const error = d.error as { message?: unknown; details?: { target?: unknown; message?: unknown }[] } | undefined;
    if (error && typeof error === 'object') {
      const detail = Array.isArray(error.details) ? error.details[0] : undefined;
      const raw = String(detail?.message ?? error.message ?? '');
      const code = /WARNINGS\.XAPI\.([A-Z_]+)/.exec(raw)?.[1];
      const message = code ? (XAPI_CODES[code] ?? code.toLowerCase().replace(/_/g, ' ')) : cleanText(raw, 200);
      return { message, field: cleanText(detail?.target, 60) };
    }
    const msg = d.reasontext ?? d.reasonText ?? d.ReasonText ?? d.reason ?? d.Reason ?? d.message ?? d.error_description ?? d.title;
    if (msg) return { message: cleanText(msg, 200) };
  }
  return { message: cleanText(text, 200) };
}

const SETUP = 'Admin > Integrations > API in the 3CX admin console';

export function describe3cxError(err: HttpError | NetworkError, ctx: AdviceContext = {}): ErrorDetails {
  const api: Api | undefined = err instanceof ThreeCxHttpError || err instanceof ThreeCxNetworkError ? err.api : undefined;

  if (err instanceof NetworkError) {
    if (err.timedOut && api === 'callcontrol' && ctx.doing) {
      return {
        cause: `3CX did not answer within the time limit while trying to ${ctx.doing}. The request may still be in progress on the phone system.`,
        next_step: 'Check threecx_calls_list before trying again, so nobody is called twice.',
      };
    }
    return {
      cause: err.timedOut ? 'The 3CX phone system did not answer in time.' : 'Could not connect to the 3CX phone system.',
      next_step:
        'Check THREECX_BASE_URL (the https address you use for the 3CX web client), that the PBX is online, and that this computer can reach it. Then try again.',
    };
  }

  const status = err.status;
  const { message, field } = vendorMessage(err.data, err.text);
  const said = message ? ` 3CX said: "${message}".` : '';

  if (api === 'token') {
    if (status === 400 || status === 401) {
      return {
        status,
        cause: `3CX rejected the API client ID or key.${said}`,
        next_step: `Check THREECX_CLIENT_ID and THREECX_CLIENT_SECRET against ${SETUP}. The key is shown only once; if it was lost, create a new key there.`,
      };
    }
    if (status === 404) {
      return {
        status,
        cause: 'The PBX has no API sign-in endpoint at this address.',
        next_step: 'Check THREECX_BASE_URL points at a 3CX V20 system (for example https://yourcompany.3cx.us), with no path after the host.',
      };
    }
  }

  if (status === 401) {
    return {
      status,
      cause: `3CX did not accept the access token.${said}`,
      next_step: `Check that the API client in ${SETUP} still exists and that its key has not been regenerated.`,
    };
  }

  if (status === 403) {
    if (api === 'callcontrol') {
      return {
        status,
        cause: `The API client is not allowed to see or control ${ctx.dn ? `extension ${ctx.dn}` : 'this extension'}.${said}`,
        next_step: `In ${SETUP}, open this API client, make sure "3CX Call Control API access" is ticked and add ${ctx.dn ? `extension ${ctx.dn}` : 'the extension'} to the extensions it monitors. The Call Control API needs 3CX AI Edition with 8 or more simultaneous calls.`,
      };
    }
    return {
      status,
      cause: `The API client's role does not allow this.${said}`,
      next_step: `In ${SETUP}, check that "3CX Configuration API access" is ticked and that the client's department and role cover this data (System Administrator covers every department). The Configuration API needs an 8SC or larger AI licence.`,
    };
  }

  if (status === 404) {
    if (api === 'callcontrol') {
      return {
        status,
        cause: `3CX could not find ${ctx.dn ? `extension ${ctx.dn} or the call on it` : 'that extension or call'}.${said}`,
        next_step: 'The call may have ended. Run threecx_calls_list to get current participant IDs, and check the extension number.',
      };
    }
    return { status, cause: `3CX could not find that item.${said}`, next_step: 'Check the ID or number, or search again to get a current one.' };
  }

  if (status === 422 || status === 400) {
    return {
      status,
      field,
      cause: `3CX could not ${ctx.doing ?? 'process the request'}.${said}`,
      next_step:
        api === 'callcontrol'
          ? 'Check that the call is still in the right state (run threecx_calls_list) and that the destination number exists.'
          : 'Check the values against the tool description and try again.',
    };
  }

  if (status === 424) {
    return {
      status,
      cause: `3CX could not ${ctx.doing ?? 'complete the request'} because a phone or destination it depends on did not respond.${said}`,
      next_step: 'Check that the phone or app is registered (threecx_extension_get) and that the destination is reachable, then try again.',
    };
  }

  const generic = genericStatusAdvice(status, '3CX');
  if (status === 429 && err.retryAfterMs !== undefined) generic.retry_after_seconds = Math.ceil(err.retryAfterMs / 1000);
  if (message) generic.cause += said;
  return generic;
}
