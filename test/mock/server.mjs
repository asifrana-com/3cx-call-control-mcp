#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Runs the mock 3CX phone system on http://127.0.0.1:<port> for manual testing, the
 * Inspector run, evals and demos. Usage: node test/mock/server.mjs [port]
 *
 * Point the server at it with:
 *   THREECX_BASE_URL=http://127.0.0.1:<port> THREECX_CLIENT_ID=mock-client THREECX_CLIENT_SECRET=mock-secret-not-real
 */

import { createServer } from 'node:http';
import { createMockPbx, MOCK_CLIENT_ID, MOCK_CLIENT_SECRET } from './pbx.mjs';

export async function startMockServer(port = 0, options = {}) {
  const pbx = createMockPbx(options);
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
    });
    const response = await pbx.fetch(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  return { pbx, server, url: `http://127.0.0.1:${address.port}` };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] ?? 0);
  const { url } = await startMockServer(port);
  console.log(`Mock 3CX running at ${url}`);
  console.log(`THREECX_BASE_URL=${url} THREECX_CLIENT_ID=${MOCK_CLIENT_ID} THREECX_CLIENT_SECRET=${MOCK_CLIENT_SECRET}`);
}
