# Contributing

Thanks for helping. Bug reports, fixes and new task-based tools are all welcome.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Tools are built around tasks, not API endpoints, and follow the rules in this repo: a `threecx_<resource>_<action>` name, a title, all four annotations, strict input and output schemas, plain-English errors with a next step. Write tools stay opt-in, and anything that acts on a live call uses preview then commit.
- Never commit real credentials, phone numbers, names or call data. Tests and examples use the invented data in `test/mock/pbx.mjs` (+1 555 01xx numbers).

## Development

```bash
npm ci
npm run check            # lint, types and tests
npm run build
npm run inspect          # MCP Inspector CLI against the mock (needs Node 22.23+ or uses Node 22 via npx)
npm run surface          # fails if the tool surface changed; update with npm run surface:write
npm run readme:check     # fails if the README tool table is stale; update with npm run readme:tools
npm run tokens:check     # tool definitions must stay within config.tokenBudget in package.json
```

If you change what a tool accepts or returns, update the mock, the tests, `tool-surface.json`, the README table and `CHANGELOG.md` in the same pull request.

## Pull requests

- Keep each pull request to one change, with tests.
- Use [Conventional Commits](https://www.conventionalcommits.org/) in titles (`feat:`, `fix:`, `docs:`...), since releases are generated from them.
- CI must be green.

By contributing you agree that your work is licensed under the Apache-2.0 licence, and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
