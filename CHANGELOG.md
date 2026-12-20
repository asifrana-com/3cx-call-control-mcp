# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-20

### Added

- Read tools: `threecx_connection_check`, `threecx_departments_list`, `threecx_extensions_list`, `threecx_extension_get`, `threecx_destinations_list`, `threecx_calls_list`, `threecx_contacts_search`.
- Opt-in write tools (`THREECX_ENABLE_WRITES=true`):
  - place, transfer, and divert or route calls, each as a preview and a commit with a signed single-use confirmation token;
  - `threecx_contact_create` with a duplicate check and `threecx_contact_update` with before and after values.
- Departments as sites, with a configurable default department.
- stdio transport by default, Streamable HTTP with bearer token, Host and Origin checks.
- Mock 3CX phone system, unit and in-process MCP tests, Inspector script, live smoke test script, 26 eval tasks with an Anthropic API runner.
- Claude Desktop bundle (`.mcpb`), Dockerfile, MCP Registry `server.json`.
