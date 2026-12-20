#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Regenerates the tool table in README.md between the TOOLS markers, from the built
 * server's tools/list. With --check, fails if the README is out of date instead.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { listBuiltTools, renderToolTable, replaceToolTable } from './lib/tools.mjs';

const file = new URL('../README.md', import.meta.url);
const readme = await readFile(file, 'utf8');
const updated = replaceToolTable(readme, renderToolTable(await listBuiltTools()));

if (process.argv.includes('--check')) {
  if (updated !== readme) {
    console.error('README.md tool table is out of date. Run `npm run readme:tools`.');
    process.exit(1);
  }
  console.log('README.md tool table is current.');
} else {
  await writeFile(file, updated);
  console.log('README.md tool table updated.');
}
