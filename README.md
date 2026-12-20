# 3CX Call Control MCP Server

Unofficial [Model Context Protocol](https://modelcontextprotocol.io) server that lets Claude, ChatGPT, Cursor and other AI assistants place, transfer and route calls on a 3CX phone system and keep its company phonebook up to date. These are the actions 3CX's own MCP server leaves out. Read-only by default. Not affiliated with 3CX Ltd.

[![npm](https://img.shields.io/npm/v/3cx-call-control-mcp)](https://www.npmjs.com/package/3cx-call-control-mcp)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![CI](https://github.com/asifrana-com/3cx-call-control-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/asifrana-com/3cx-call-control-mcp/actions)
[![MCP Registry](https://img.shields.io/badge/MCP%20Registry-com.asifrana%2F3cx--call--control-black)](https://registry.modelcontextprotocol.io)
[![Glama](https://glama.ai/mcp/servers/asifrana-com/3cx-call-control-mcp/badge)](https://glama.ai/mcp/servers/asifrana-com/3cx-call-control-mcp)

Built and maintained by **Asif Ali Rana**. Need it set up for your business, hosted in your own cloud, or extended? → [asifrana.com/mcp/3cx-call-control](https://asifrana.com/mcp/3cx-call-control/?utm_source=github&utm_medium=readme&utm_campaign=3cx-call-control)

<!-- TODO: record docs/demo.gif (20-40 s, mock phone system): "Transfer the caller on Alex's line to the front desk queue", showing the preview and the commit. -->
![3CX Call Control MCP Server demo: an assistant previews and then transfers a call to a queue](docs/demo.gif)

## Works alongside 3CX's own MCP server

Since V20 Update 10, 3CX ships its own MCP server, and in September 2026 3CX started encouraging its partners to build on MCP ([3CX blog, 10 Sep 2026](https://www.3cx.com/blog/news/mcp-server-partner-opportunities/)). 3CX's server is strong on reporting and admin: recordings, voicemail, queues, logs, profiles. It does not place, transfer, divert or route calls, and it does not add or edit phonebook contacts.

This server does exactly those things, through 3CX's Call Control and Configuration APIs. **Run both side by side:** 3CX's server for reports and admin, this one for live call handling and the phonebook. Tool names here all start with `threecx_`, so they don't clash.

## What you can ask

- "Who's on the phone at the Riverside clinic right now?"
- "Transfer the caller on Alex's line to the front desk queue." *(shows a preview first: which call, which caller, which queue)*
- "The call ringing on 102: send it to Jordan's voicemail instead."
- "Call +1 555 0142 from my desk phone on extension 101."
- "Is +1 555 0199 in our phonebook? If not, add them as Dana Example from Riverside Café."
- "Pat Sample's mobile is now +1 555 0144. Update the phonebook."
- "Which extensions at Hillcrest have no phone signed in?"
- "Who answers calls in the Riverside Front Desk queue?"

## Install

[![Install in Claude Desktop](https://img.shields.io/badge/Claude%20Desktop-.mcpb-D97757)](https://github.com/asifrana-com/3cx-call-control-mcp/releases/latest)
[![Install in VS Code](https://img.shields.io/badge/VS%20Code-Install-007ACC)](https://insiders.vscode.dev/redirect/mcp/install?name=3cx-call-control&inputs=%5B%7B%22type%22%3A%22promptString%22%2C%22id%22%3A%22threecx_base_url%22%2C%22description%22%3A%223CX%20address%2C%20e.g.%20https%3A//yourcompany.3cx.us%22%7D%2C%7B%22type%22%3A%22promptString%22%2C%22id%22%3A%22threecx_client_id%22%2C%22description%22%3A%223CX%20API%20client%20ID%22%7D%2C%7B%22type%22%3A%22promptString%22%2C%22id%22%3A%22threecx_client_secret%22%2C%22description%22%3A%223CX%20API%20key%22%2C%22password%22%3Atrue%7D%5D&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%223cx-call-control-mcp%22%5D%2C%22env%22%3A%7B%22THREECX_BASE_URL%22%3A%22%24%7Binput%3Athreecx_base_url%7D%22%2C%22THREECX_CLIENT_ID%22%3A%22%24%7Binput%3Athreecx_client_id%7D%22%2C%22THREECX_CLIENT_SECRET%22%3A%22%24%7Binput%3Athreecx_client_secret%7D%22%7D%7D)
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=3cx-call-control&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIjNjeC1jYWxsLWNvbnRyb2wtbWNwIl0sImVudiI6eyJUSFJFRUNYX0JBU0VfVVJMIjoiaHR0cHM6Ly95b3VyY29tcGFueS4zY3gudXMiLCJUSFJFRUNYX0NMSUVOVF9JRCI6ImNsYXVkZS1tY3AiLCJUSFJFRUNYX0NMSUVOVF9TRUNSRVQiOiJ5b3VyLWFwaS1rZXkifX0=)

**Claude Code**

```bash
claude mcp add 3cx-call-control \
  -e THREECX_BASE_URL=https://yourcompany.3cx.us \
  -e THREECX_CLIENT_ID=claude-mcp \
  -e THREECX_CLIENT_SECRET=your-api-key \
  -- npx -y 3cx-call-control-mcp
```

**Standard config** (Claude Desktop, Cursor, Windsurf and most other apps)

```json
{
  "mcpServers": {
    "3cx-call-control": {
      "command": "npx",
      "args": ["-y", "3cx-call-control-mcp"],
      "env": {
        "THREECX_BASE_URL": "https://yourcompany.3cx.us",
        "THREECX_CLIENT_ID": "claude-mcp",
        "THREECX_CLIENT_SECRET": "your-api-key"
      }
    }
  }
}
```

This starts read-only. To let the assistant place, transfer and route calls and edit the phonebook, add `"THREECX_ENABLE_WRITES": "true"` to `env`. Each call action still shows a preview and needs a second, confirmed step.

<details><summary>Claude Desktop (.mcpb, no config file needed)</summary>

1. Download `3cx-call-control-mcp.mcpb` from the [latest release](https://github.com/asifrana-com/3cx-call-control-mcp/releases/latest).
2. Double-click it, or drag it into Claude Desktop's **Settings > Extensions**.
3. Fill in the 3CX address, API client ID and API key. The key is stored in your system keychain.
4. Turn on "Allow call actions and phonebook changes" only if you want write tools.
</details>

<details><summary>VS Code</summary>

Click the VS Code badge above, or add this to `.vscode/mcp.json`. VS Code asks for the values and keeps the API key secret.

```json
{
  "inputs": [
    { "type": "promptString", "id": "threecx_base_url", "description": "3CX address, e.g. https://yourcompany.3cx.us" },
    { "type": "promptString", "id": "threecx_client_id", "description": "3CX API client ID" },
    { "type": "promptString", "id": "threecx_client_secret", "description": "3CX API key", "password": true }
  ],
  "servers": {
    "3cx-call-control": {
      "command": "npx",
      "args": ["-y", "3cx-call-control-mcp"],
      "env": {
        "THREECX_BASE_URL": "${input:threecx_base_url}",
        "THREECX_CLIENT_ID": "${input:threecx_client_id}",
        "THREECX_CLIENT_SECRET": "${input:threecx_client_secret}"
      }
    }
  }
}
```
</details>

<details><summary>Cursor</summary>

Click the Cursor badge above and replace the placeholder values, or put the standard config in `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project).
</details>

<details><summary>Codex, Goose, Kiro</summary>

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.3cx-call-control]
command = "npx"
args = ["-y", "3cx-call-control-mcp"]
env = { THREECX_BASE_URL = "https://yourcompany.3cx.us", THREECX_CLIENT_ID = "claude-mcp", THREECX_CLIENT_SECRET = "your-api-key" }
```

**Goose:** run `goose configure`, choose **Add Extension > Command-line Extension**, enter `npx -y 3cx-call-control-mcp` as the command and add the three `THREECX_` variables.

**Kiro:** put the standard config in `.kiro/settings/mcp.json`.
</details>

<details><summary>Docker</summary>

```bash
docker build -t 3cx-call-control-mcp https://github.com/asifrana-com/3cx-call-control-mcp.git
docker run -i --rm \
  -e THREECX_BASE_URL -e THREECX_CLIENT_ID -e THREECX_CLIENT_SECRET \
  3cx-call-control-mcp
```
</details>

## Get your 3CX credentials

You need 3CX V20 with an **8SC or larger AI Edition licence**: 3CX only offers its Call Control and Configuration APIs on those plans.

1. Sign in to the 3CX admin console as the System Owner and open **Admin > Integrations > API**. Click **Add**.
2. **Client ID:** a name such as `claude-mcp`. 3CX also uses it as the number of this integration's route point, so pick something that is not an extension number.
3. **Read-only start:** tick **3CX Configuration API access**. Choose the department(s) the assistant should see and the lowest role that lets it list users and the phonebook. A System Administrator role covers every department; a narrower department and role keep the assistant out of other sites.
4. **For live calls:** tick **3CX Call Control API access** and add the extensions it may see and control (for example the front desk). The server cannot see or touch calls on any other extension.
5. Save. 3CX shows the **API key once**: copy it straight into your MCP client's settings or a password manager. If it is lost, generate a new one on the same page.
6. Use your 3CX address (the one you open the web client with, for example `https://yourcompany.3cx.us`) as `THREECX_BASE_URL`, the client ID as `THREECX_CLIENT_ID` and the key as `THREECX_CLIENT_SECRET`.

Then ask the assistant to "check the 3CX connection": `threecx_connection_check` shows the PBX version, which APIs answer and which extensions it can control.

## Configuration

| Variable | Required | What it does |
|---|---|---|
| `THREECX_BASE_URL` | Yes | Your 3CX address, e.g. `https://yourcompany.3cx.us`. Must be https. |
| `THREECX_CLIENT_ID` | Yes | API client ID from Admin > Integrations > API. |
| `THREECX_CLIENT_SECRET` | Yes | The API key shown when the API client was created. |
| `THREECX_DEFAULT_DEPARTMENT` | No | Department (site) name or ID used when a request doesn't name one. Without it, lists cover every department. |
| `THREECX_ENABLE_WRITES` | No | `true` adds the tools that place, transfer and route calls and edit the phonebook. Off by default. |
| `READ_ONLY` / `--read-only` | No | `true` always removes write tools, even if writes are enabled. |
| `THREECX_TIMEOUT_MS` | No | Timeout for reads, default 15000. |
| `THREECX_CALL_ACTION_TIMEOUT_MS` | No | How long to wait for 3CX to confirm a call action, default 45000. |
| `MCP_CONFIRMATION_SECRET` | No | Signs preview tokens. Random per process by default; set it (16+ characters) only when several processes must accept each other's previews. |
| `MCP_HTTP` / `--http` | No | Serve Streamable HTTP instead of stdio (for self-hosting). |
| `MCP_HTTP_TOKEN` | With HTTP | Bearer token clients must send (32+ characters, e.g. `openssl rand -base64 32`). |
| `MCP_HTTP_HOST`, `MCP_HTTP_PORT` | No | Listen address, default `127.0.0.1:3000`. |
| `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS` | No | Comma-separated host names and browser origins allowed in HTTP mode. Required when listening beyond localhost. |
| `LOG_LEVEL` | No | `debug`, `info` (default), `warn`, `error` or `silent`. Logs go to stderr. |

## Tools

<!-- TOOLS:START -->
| Tool | Type | What it does |
|---|---|---|
| `threecx_connection_check` | Read | Checks that the server can sign in to the 3CX phone system and reports what it can reach: the PBX version, whether the Configuration API (directory, phonebook) and the Call Control API (live calls) answer, and which extensions the API client is allowed to control. |
| `threecx_departments_list` | Read | Lists the departments in the 3CX phone system. |
| `threecx_extensions_list` | Read | Lists extensions (users) in the 3CX phone system with their number, name, whether a phone is signed in, their status profile and departments. |
| `threecx_extension_get` | Read | Gets one extension: the person's name, status and departments, the phones and apps signed in to it (device IDs used when placing a call), and the calls it is on right now with their participant IDs. |
| `threecx_destinations_list` | Read | Lists the places a call can be sent other than a person: call queues, ring groups and digital receptionists (IVR menus), with their numbers and departments. |
| `threecx_calls_list` | Read | Lists the calls happening right now on the extensions this API client monitors, grouped by call. |
| `threecx_contacts_search` | Read | Searches the 3CX company phonebook, which 3CX uses to show caller names. |
| `threecx_call_place_preview` | Write, step 1: preview (changes nothing) | Shows exactly what placing a call would do, without calling anyone: which extension and which of its phones will make the call, and what the number to call is (a person, queue, ring group or outside number). |
| `threecx_call_place_commit` | Write, step 2: commit (needs the preview token) | Places the call shown by threecx_call_place_preview: the chosen phone of the extension calls the number. |
| `threecx_call_transfer_preview` | Write, step 1: preview (changes nothing) | Shows exactly what a transfer would do, without changing the call: which call (extension, caller name and number) and where it would go (a person, queue, ring group, IVR, voicemail box or outside number). |
| `threecx_call_transfer_commit` | Write, step 2: commit (needs the preview token) | Transfers the call shown by threecx_call_transfer_preview. |
| `threecx_call_route_preview` | Write, step 1: preview (changes nothing) | Shows exactly what diverting or routing a call would do, without changing it: which call (extension, caller name and number), the mode, and where it would go. |
| `threecx_call_route_commit` | Write, step 2: commit (needs the preview token) | Diverts or routes the call shown by threecx_call_route_preview. |
| `threecx_contact_create` | Write | Adds a contact to the 3CX company phonebook, so 3CX shows their name when they call. |
| `threecx_contact_update` | Write | Changes fields of an existing phonebook contact, found with threecx_contacts_search. |
<!-- TOOLS:END -->

**Departments are 3CX's sites.** Lists use `THREECX_DEFAULT_DEPARTMENT` unless a request passes `department_id` or `all_departments`, so a multi-site business can ask about one clinic or all of them.

**Call actions work in two steps.** The preview tool checks the call and the destination and returns a plain-language summary (for example *Transfer the call between extension 101 and "Riverside Café" (+15550100) to queue 800 (Riverside Front Desk)*) plus a confirmation token. The commit tool needs the same arguments and that token. Tokens work once, for 3 minutes. Before acting, the commit checks the call is still the same call and in the right state; if not, nothing happens.

**What 3CX does not offer:** an attended (announced) transfer. Transfers are blind, and 3CX returns the call to the extension if the destination does not answer. There is also no API for sending SMS or chat messages.

## Security and privacy

- Runs on your machine (or your own server). It talks only to your 3CX system, using the API client you created. No telemetry: it sends nothing to the author or anyone else.
- Read-only by default. Write tools are opt-in, and placing, transferring and routing calls need a confirmed preview.
- It can only see and control the extensions you add to the API client, and only the departments its role allows.
- Caller names, caller IDs and phonebook fields are free text from outside your company. The server strips hidden and control characters and labels them as data, never instructions.
- Logs contain the tool name, duration and outcome only: no phone numbers, names or keys.
- You are responsible for following calling, caller-ID and recording laws where you operate, and your 3CX licence terms. A hosted, multi-customer service built on this server may need an agreement with 3CX (EULA §2.3).

## Self-hosting for a team

Draft guide: [Docker Compose](docs/hosting/docker-compose.md) (written, not yet tested against a live 3CX system). Cloudflare Workers and Google Cloud Run guides are planned.

HTTP mode requires a bearer token, checks the `Host` and `Origin` headers, listens on `127.0.0.1` unless told otherwise, and never forwards your assistant's token to 3CX: the server always uses its own API client.

## Troubleshooting

| Problem | Fix |
|---|---|
| `3CX rejected the API client ID or key.` | Check `THREECX_CLIENT_ID` and `THREECX_CLIENT_SECRET`. The key is shown only once; if in doubt, generate a new one in Admin > Integrations > API. |
| `The PBX has no API sign-in endpoint at this address.` | `THREECX_BASE_URL` must be the bare https address of a V20 system, with no path. |
| `The API client is not allowed to see or control extension 301.` | Add the extension to the API client's monitored extensions, with "3CX Call Control API access" ticked. Needs AI Edition 8SC or larger. |
| `The API client's role does not allow this.` | Tick "3CX Configuration API access" and give the client a department and role that cover the data. |
| `Extension 101 has 2 phones or apps signed in.` | Say which phone to use; the error lists the device IDs. |
| `The confirmation token has expired.` | Previews last 3 minutes. Ask again and confirm sooner. |
| A commit says `outcome: pending`. | 3CX did not confirm in time; the action may still complete. Check active calls before trying again. |
| Calls on some extensions never appear. | Only monitored extensions are visible. Add them to the API client. |
| `Could not connect to the 3CX phone system.` | Check the address, that the PBX is online, and that this computer can reach it (VPN or firewall). |

## Support and custom work

- Bugs and feature requests: [GitHub issues](https://github.com/asifrana-com/3cx-call-control-mcp/issues).
- Security: see [SECURITY.md](SECURITY.md).
- Setup for your sites, hosting, custom tools or a connector for another system: [asifrana.com/mcp/3cx-call-control](https://asifrana.com/mcp/3cx-call-control/?utm_source=github&utm_medium=readme&utm_campaign=3cx-call-control) or hola@asifrana.com.

## Development

```bash
git clone https://github.com/asifrana-com/3cx-call-control-mcp.git
cd 3cx-call-control-mcp
npm ci
npm run check          # lint, types and tests (against the built-in mock phone system)
npm run build
npm run mock           # mock 3CX on http://127.0.0.1:5999 with invented sample data
npm run inspect        # MCP Inspector CLI: tools/list and a call per read tool, against the mock
npm run tokens         # approximate token cost of the tool definitions
npm run evals          # 20+ multi-step tasks with Claude (needs ANTHROPIC_API_KEY)
npm run smoke          # live smoke test against a real 3CX test system (see scripts/smoke.mjs)
```

The mock in `test/mock/` imitates the parts of 3CX's APIs this server uses. All its names and numbers are invented (+1 555 01xx numbers). After changing tools, run `npm run surface:write` and `npm run readme:tools`.

## License and disclaimer

Apache-2.0. See [LICENSE](LICENSE).

This is an independent open-source project. It is not affiliated with, endorsed by or sponsored by 3CX Ltd. 3CX is a trademark of 3CX Ltd; the name is used only to describe compatibility.

**Your responsibility.** You install and run this server yourself, with your own 3CX credentials. Before connecting it, make sure your use is allowed under your agreement and API terms with 3CX, and that any calls or messages it sends follow the law where you and your customers are. The software is provided as is, without warranty; see [LICENSE](LICENSE).
