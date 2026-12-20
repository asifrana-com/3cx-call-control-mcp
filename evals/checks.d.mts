// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

export declare function grade(
  task: Record<string, unknown>,
  run: { answer: string; actions: { path: string; method?: string; body: Record<string, unknown> }[] },
): string[];
