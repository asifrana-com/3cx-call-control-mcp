#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Writes tool-surface.json (with --write) or checks it is current (default).
 * Run `npm run build` first. The test suite checks the same thing from source.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { listBuiltTools, surfaceOf } from './lib/tools.mjs';

const file = new URL('../tool-surface.json', import.meta.url);
const current = JSON.stringify(surfaceOf(await listBuiltTools()), null, 2) + '\n';

if (process.argv.includes('--write')) {
  await writeFile(file, current);
  console.log('tool-surface.json updated.');
} else {
  const saved = await readFile(file, 'utf8').catch(() => '');
  if (saved !== current) {
    console.error('The tool surface changed. If that is intended, run `npm run surface:write` and mention it in the changelog.');
    process.exit(1);
  }
  console.log('tool-surface.json is current.');
}
