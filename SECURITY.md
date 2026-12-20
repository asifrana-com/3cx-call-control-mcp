# Security policy

## Reporting a vulnerability

Please report security problems privately, not in public issues.

1. Use GitHub's **private vulnerability reporting**: the "Report a vulnerability" button on the [Security tab](https://github.com/asifrana-com/3cx-call-control-mcp/security/advisories/new).
2. If that is not possible, email **hola@asifrana.com** with "Security: 3cx-call-control-mcp" in the subject.

Include the version, how you run it (stdio or HTTP), steps to reproduce and the impact you see. Do not include real API keys, phone numbers or call data; use the mock phone system (`npm run mock`) to show the problem where you can.

You can expect an acknowledgement within 3 working days and a plan or fix within 30 days. We will credit you in the release notes unless you prefer otherwise.

## Supported versions

Only the latest released version receives security fixes.

## What this server does to stay safe

- Credentials come only from environment variables (or the MCP client's secret store) and are never logged, echoed or sent anywhere except your own 3CX system.
- Read-only by default. Write tools appear only with `THREECX_ENABLE_WRITES=true`, and `READ_ONLY=true` always removes them.
- Placing, transferring and routing calls need a preview and a signed, single-use confirmation token bound to the exact arguments, valid for 3 minutes.
- Call actions are never retried automatically, so a slow answer cannot ring someone twice.
- Free text from callers and the phonebook is stripped of control and invisible characters and labelled as data.
- HTTP mode requires a bearer token, validates `Host` and `Origin`, binds to 127.0.0.1 by default and never forwards the client's token to 3CX.
- Redirects from the 3CX address are not followed, so credentials are never sent to another host.
- Logs hold only tool names, durations and outcomes.

## Scope

In scope: this repository's code, its npm package, `.mcpb` bundle and container image. Out of scope: 3CX itself (report those to 3CX) and the MCP clients that run this server.
