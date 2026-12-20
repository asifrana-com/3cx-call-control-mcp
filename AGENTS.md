# AGENTS.md

Notes for AI coding agents working on this repository.

## What this is

An MCP server (TypeScript, Node 22+, ESM) for the 3CX phone system: read tools for extensions, departments, queues, ring groups, IVRs, live calls and the phonebook, plus opt-in write tools that place, transfer and route calls (preview then commit) and create or update phonebook contacts. It uses `@modelcontextprotocol/server` 2.x and Zod v4. Never add `@modelcontextprotocol/sdk` 1.x.

## Commands

- `npm ci` then `npm run check` (lint, types, tests). Tests run against the mock phone system in `test/mock/pbx.mjs`; no network or credentials needed.
- `npm run build`, then `npm run surface`, `npm run readme:check`, `npm run tokens:check`, `npm run inspect`.
- After changing a tool: `npm run surface:write` and `npm run readme:tools`, and update `CHANGELOG.md`.

## Layout

- `src/index.ts` CLI entry (stdio default, `--http`); `src/server.ts` builds the server and its instructions; `src/config.ts` env parsing.
- `src/client.ts` 3CX API client (OAuth client credentials, Configuration API under `/xapi/v1`, Call Control API under `/callcontrol`). Call actions are never retried.
- `src/advice.ts` plain-English error advice; `src/directory.ts` department and number lookups.
- `src/tools/*.ts` one file per area. `src/lib/*` generic helpers (HTTP with retries, errors, annotations, preview tokens, formatting, logging, HTTP transport).
- `test/` unit and in-process MCP tests; `evals/` model evals; `scripts/` repo tooling.

## Rules that must hold

- Tool names `threecx_<resource>_<action>`; every tool has a title, all four annotations, a strict input schema, an output schema, and returns `structuredContent` plus the same JSON as text.
- Descriptions explain what, when and limits, like notes for a new colleague. No instructions to the model and no promotion.
- Read-only by default. Write tools register only when `THREECX_ENABLE_WRITES=true` and not `READ_ONLY`.
- Anything acting on a live call is a preview tool plus a commit tool that requires the preview's confirmation token.
- Errors are `isError` results with cause, field, valid values and a next step.
- Text from 3CX (names, caller IDs, phonebook fields) goes through `cleanText` and is labelled as data.
- Logs go to stderr and contain metadata only. Never log bodies, numbers, names or secrets.
- Test data is invented (+1 555 01xx numbers). Never add real customer data.
