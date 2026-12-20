// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Every tool sets a title and all four annotation hints explicitly, so clients never fall
 * back to the spec's pessimistic defaults or guess.
 */

export interface ToolHints {
  title: string;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

/** A tool that only reads from the vendor system. */
export function readOnlyTool(title: string): ToolHints {
  return {
    title,
    annotations: { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  };
}

/** A tool that changes something in the vendor system. */
export function writeTool(title: string, opts: { destructive: boolean; idempotent: boolean }): ToolHints {
  return {
    title,
    annotations: {
      title,
      readOnlyHint: false,
      destructiveHint: opts.destructive,
      idempotentHint: opts.idempotent,
      openWorldHint: true,
    },
  };
}
