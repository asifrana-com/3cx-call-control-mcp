# Self-hosting with Docker Compose

> Status: written carefully but **not yet tested**: Docker was not available when this guide was written, and no live 3CX system has been connected yet. Please report problems in an issue.

This runs one shared instance in HTTP mode for a team, next to (or on) a machine that can reach your 3CX system. Each person's MCP client connects to it with a bearer token. The server uses its own 3CX API client for every request; it never forwards a client's token to 3CX.

## 1. Create a `.env` file

```bash
THREECX_BASE_URL=https://yourcompany.3cx.us
THREECX_CLIENT_ID=claude-mcp
THREECX_CLIENT_SECRET=paste-the-api-key
# THREECX_DEFAULT_DEPARTMENT=Riverside Clinic
# THREECX_ENABLE_WRITES=true

# Clients send this as "Authorization: Bearer <token>". Generate with: openssl rand -base64 32
MCP_HTTP_TOKEN=change-me-to-a-long-random-value
```

Keep `.env` out of version control and readable only by the account that runs Docker.

## 2. `compose.yaml`

```yaml
services:
  3cx-call-control-mcp:
    image: ghcr.io/asifrana-com/3cx-call-control-mcp:latest
    # or build from a clone of the repo:
    # build: .
    restart: unless-stopped
    env_file: .env
    environment:
      MCP_HTTP: "true"
      MCP_HTTP_HOST: "0.0.0.0"   # inside the container; the port below is published on localhost only
      MCP_HTTP_PORT: "3000"
      MCP_ALLOWED_HOSTS: "localhost,127.0.0.1"
    ports:
      - "127.0.0.1:3000:3000"
    read_only: true
    security_opt:
      - no-new-privileges:true
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "-", "--header", "Host: localhost", "http://127.0.0.1:3000/healthz"]
      interval: 30s
      timeout: 5s
      retries: 3
```

Start it with `docker compose up -d` and check `docker compose ps` shows it healthy.

## 3. Connect clients

The endpoint is `http://localhost:3000/mcp`.

Claude Code:

```bash
claude mcp add --transport http 3cx-call-control http://localhost:3000/mcp \
  --header "Authorization: Bearer $MCP_HTTP_TOKEN"
```

Other clients that support Streamable HTTP take the URL plus an `Authorization` header.

## Reaching it from other machines

Put it behind a reverse proxy that terminates HTTPS (Caddy, nginx, Traefik), and:

- set `MCP_ALLOWED_HOSTS` to the public host name, for example `mcp.example.com`;
- if browser-based clients connect, set `MCP_ALLOWED_ORIGINS` to their host names;
- publish the port to the proxy only, never directly to the internet;
- give every person or team its own token where possible, and rotate tokens when people leave.

A single shared instance acts with one 3CX API client for everyone who has the token, so limit the API client to the departments and extensions that group should reach. Offering this as a hosted service to other companies may need an agreement with 3CX (EULA §2.3).
