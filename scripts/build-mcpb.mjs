#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Builds the Claude Desktop bundle (3cx-call-control-mcp.mcpb): the built server, production
 * dependencies only, manifest.json, LICENSE and README. Unsigned; the release workflow signs it.
 * Run `npm run build` first.
 */

import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const out = new URL('build/mcpb/', root);
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd: cwd.pathname, stdio: 'inherit' });

const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
if (manifest.version !== pkg.version) {
  console.error(`manifest.json version ${manifest.version} does not match package.json ${pkg.version}.`);
  process.exit(1);
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(new URL('dist/', root), new URL('server/', out), { recursive: true });
for (const f of ['manifest.json', 'icon.png', 'LICENSE', 'README.md', 'package-lock.json']) await cp(new URL(f, root), new URL(f, out));
// server.js reads its version from ../package.json, so ship a trimmed copy.
const slim = { name: pkg.name, version: pkg.version, type: pkg.type, license: pkg.license, dependencies: pkg.dependencies };
await writeFile(new URL('package.json', out), JSON.stringify(slim, null, 2) + '\n');

// Production dependencies only, exactly as locked. npm 11 via npx (see BUILD notes).
run('npx', ['-y', 'npm@11', 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], out);
await rm(new URL('package-lock.json', out));

run('npx', ['mcpb', 'validate', 'manifest.json'], out);
run('npx', ['mcpb', 'pack', out.pathname, new URL(`${pkg.name}.mcpb`, root).pathname], root);
console.log(`Built ${pkg.name}.mcpb (unsigned).`);
