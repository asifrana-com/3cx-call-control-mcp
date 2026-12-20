# Installing the 3CX Call Control MCP server (instructions for AI assistants such as Cline)

This server connects an assistant to a 3CX V20 phone system. It runs locally with `npx`, needs Node.js 22 or newer, and talks only to the user's own 3CX system.

## 1. Ask the user for three values

1. **3CX address**: the https address they open the 3CX web client with, for example `https://yourcompany.3cx.us`.
2. **API client ID** and 3. **API key**: created in the 3CX admin console under **Admin > Integrations > API > Add**. Tick "3CX Configuration API access" (choose the departments and a role that can read users and the phonebook) and, for live calls, "3CX Call Control API access" with the extensions to monitor. The key is shown only once. This needs a 3CX AI Edition licence with 8 or more simultaneous calls.

Do not guess these values and do not write the API key anywhere except the MCP settings file.

## 2. Add the server to the MCP settings

```json
{
  "mcpServers": {
    "3cx-call-control": {
      "command": "npx",
      "args": ["-y", "3cx-call-control-mcp"],
      "env": {
        "THREECX_BASE_URL": "https://yourcompany.3cx.us",
        "THREECX_CLIENT_ID": "claude-mcp",
        "THREECX_CLIENT_SECRET": "the-api-key"
      }
    }
  }
}
```

Optional settings:

- `"THREECX_DEFAULT_DEPARTMENT": "Riverside Clinic"` limits lists to one site unless asked otherwise.
- `"THREECX_ENABLE_WRITES": "true"` adds tools that place, transfer and route calls and edit the phonebook. Only add it if the user asks for those actions. Call actions are always previewed and need a confirmation token.

## 3. Check it works

Call the `threecx_connection_check` tool. It reports the PBX version, whether both 3CX APIs answer, and which extensions the API client can control. Its error messages say exactly what to fix in the 3CX admin console.
