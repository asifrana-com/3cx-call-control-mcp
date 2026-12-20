#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Generates docs/social-preview.png (1280x640, the GitHub social preview) in the
 * asifrana.com style. Needs Google Chrome (or CHROME_PATH) and the site fonts
 * (FONTS_DIR, default: the asifrana.com repo next to this workspace). No vendor logo.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fontsDir = process.env.FONTS_DIR;
if (!fontsDir) throw new Error('Set FONTS_DIR to a folder with the site fonts (e.g. asifrana.com/public/fonts).');
const executablePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const font = (f) => {
  const file = path.join(fontsDir, f);
  return existsSync(file) ? `url('data:font/woff2;base64,${readFileSync(file).toString('base64')}')` : 'local("Helvetica")';
};

const W = 1280;
const H = 640;
const content = {
  eyebrow: 'Open-source MCP server',
  title: '3CX Call Control<br>MCP Server',
  pills: ['Place, transfer and route calls', 'Phonebook updates', 'Read-only by default'],
};

const css = `
@font-face { font-family: B; src: ${font('schibsted-grotesk-latin-wght.woff2')}; font-weight: 400 900; }
@font-face { font-family: G; src: ${font('geist-latin-wght.woff2')}; font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
body { width: ${W}px; height: ${H}px; background: #FAFAF7; color: #0E1013; font-family: G, sans-serif; position: relative; overflow: hidden; }
.dots { position: absolute; inset: 0; background-image: radial-gradient(circle at 1px 1px, rgba(14,16,19,.10) 1px, transparent 0); background-size: 26px 26px;
  -webkit-mask-image: radial-gradient(70% 90% at 90% 10%, #000 10%, transparent 70%); }
.glow { position: absolute; right: -140px; bottom: -180px; width: 560px; height: 560px; border-radius: 50%; background: radial-gradient(circle, rgba(255,74,18,.30), transparent 65%); }
.wrap { position: absolute; inset: 64px 72px; display: flex; flex-direction: column; }
.logo { display: flex; align-items: center; gap: 12px; font-family: B; font-weight: 800; font-size: 32px; letter-spacing: -.035em; }
.logo i { width: 16px; height: 16px; background: #FF4A12; border-radius: 3px; display: block; }
.eyebrow { margin-top: auto; font-size: 24px; font-weight: 600; color: #5D6169; }
h1 { margin-top: 16px; font-family: B; font-weight: 800; font-size: 76px; line-height: 1.02; letter-spacing: -.035em; max-width: 1040px; }
.meta { margin-top: 34px; display: flex; gap: 14px; }
.pill { padding: 12px 22px; border-radius: 999px; background: #0E1013; color: #FAFAF7; font-size: 24px; font-weight: 600; }
.pill.light { background: #EDEDE6; color: #0E1013; }
`;

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>
<div class="dots"></div><div class="glow"></div>
<div class="wrap"><div class="logo"><i></i>asif rana</div>
<p class="eyebrow">${esc(content.eyebrow)}</p><h1>${content.title}</h1>
<div class="meta">${content.pills.map((p, i) => `<span class="pill${i ? ' light' : ''}">${esc(p)}</span>`).join('')}</div></div></body></html>`;

mkdirSync(path.join(root, 'docs'), { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.setContent(html, { waitUntil: 'load' });
// eslint-disable-next-line no-undef -- runs in the browser page
await page.evaluate(() => document.fonts.ready);
const out = path.join(root, 'docs', 'social-preview.png');
await page.screenshot({ path: out });
await browser.close();
console.log(`Wrote ${path.relative(root, out)} (${W}x${H}).`);
