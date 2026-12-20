// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

export declare const TOOLS_START: string;
export declare const TOOLS_END: string;
export interface ListedTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: { properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown };
  outputSchema?: { properties?: Record<string, unknown> };
  annotations?: Record<string, unknown>;
}
export declare function listBuiltTools(opts?: { writes?: boolean }): Promise<ListedTool[]>;
export declare function surfaceOf(tools: ListedTool[]): unknown[];
export declare function renderToolTable(tools: ListedTool[]): string;
export declare function replaceToolTable(readme: string, table: string): string;
export declare function tokenEstimate(tools: ListedTool[]): { per: { name: string; chars: number; tokens: number }[]; total: number };
