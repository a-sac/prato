---
id: NNN
slug: short-slug
milestone: M?
critical: false        # true if it touches auth/OAuth, MCP auth, data-altering migrations, privacy boundaries, nutrition math
deps: []
blocked_on: ""         # set only for product/money/irreversible questions
---

# NNN — Title

## Goal
One paragraph: the user value and why now.

## Acceptance criteria
- [ ] AC1 — Given … When … Then …
- [ ] Privacy: …
- [ ] pt-PT copy / a11y: …
- [ ] Token budget (if MCP): …

## Design
- Domain (pure): functions/types to add in `packages/domain/src/...`
- API / MCP: routes and tool actions, request/response shapes (brief vs full)
- DB: schema changes / migration
- UI: screens/components, states (loading/empty/error/offline)

## Test plan
- Property tests: invariants …
- Contract tests: …
- E2E: journey …

## Out of scope
…

## Risks / notes
…
