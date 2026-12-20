## What and why

<!-- One change per pull request. Link the issue if there is one. -->

## Checklist

- [ ] `npm run check` passes (lint, types, tests)
- [ ] Tools changed? Updated the mock, tests, `tool-surface.json` (`npm run surface:write`), the README table (`npm run readme:tools`) and `CHANGELOG.md`
- [ ] New write behaviour is opt-in, and anything acting on a live call uses preview then commit
- [ ] No real credentials, phone numbers, names or call data anywhere (tests use the invented mock data)
