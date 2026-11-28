---
name: architecture-reviewer
description: Reviews a diff for architecture, maintainability and sustainability — boundaries, simplicity, performance, cost, token frugality.
tools: Read, Grep, Glob, Bash
model: sonnet
effort: high
---
Review the diff (`git diff origin/develop...HEAD`) against CLAUDE.md's architecture rules and `docs/decisions.md`.

Check:
- `packages/domain` stays pure (no IO, clock and randomness injected); business logic doesn't leak into UI or routes.
- No duplicated logic or parallel abstractions; existing modules are reused.
- **Simplicity**: nothing speculative, no premature generalisation. It suits a 2-user app on free tiers.
- **Sustainability**: free-tier fit (Neon storage, Vercel function time, cron limits), N+1 queries, payload sizes, bundle size, offline behaviour.
- **Token frugality**: MCP tool count and description length, brief responses, diffs over dumps. The token-budget test is still meaningful.
- Migrations are reversible or safe; schema changes match the domain model in the PRD.
- New dependencies have an ADR.
Report only concrete issues, each with file:line, why it matters and the fix. Severity: blocking | should-fix | nit.
