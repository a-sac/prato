# Prato — guide for Claude

Prato is a personal, phone-first PWA (UI in **pt-PT**, metric units) for a two-person household. It plans weekly meals from a dietitian's plan and the dishes the household already cooks, builds one shared shopping list (food and non-food) with a cost estimate per supermarket, and learns from what was actually eaten. It is also a remote **MCP server**, so each user's own Claude (claude.ai web and mobile) can plan, adapt and log meals.

Read before working: `docs/PRD.md` (what and why), `docs/backlog.md` (what's next), `docs/decisions.md` (decisions already made — don't relitigate them), `docs/safety.md` (non-negotiable rules).

## Architecture rules (hard)
1. **`packages/domain` is pure TypeScript**: no IO, no DB, no fetch, no Date.now() without an injected clock, no randomness without an injected seed. All nutrition math, planning, compliance, grocery aggregation, price estimation and scoring live here, with property-based tests (fast-check).
2. **The server validates everything.** Claude (via MCP) sends intent; the domain computes and validates. Never trust model-provided nutrition numbers without bounds checks.
3. **App-first, token-frugal.** Every routine flow must work in the app with zero Claude usage. MCP tools are few and coarse (`action` enums) and return brief digests by default (`detail: "full"` on request). The CI token-budget test (`apps/app/server/mcp/__tests__/token-budget.test.ts`) must stay green: tool definitions ≤ 2.5k tokens total, brief responses ≤ 800 tokens.
4. **Privacy between household members.** Health, athlete, measurement, supplement and compliance data belong to one person. Every query is scoped by `personId` from the session; MCP tools are scoped to the OAuth user. Leaks between members are critical bugs. Tests must cover this.
5. **i18n**: every user-facing string lives in `apps/app/src/i18n/pt-PT.ts`. No hard-coded UI copy. Code, identifiers, commits, tool descriptions and docs are in English.
6. **No personal data in the repo.** It is public. `data/` is private and gitignored. Fixtures are synthetic. Never copy content from `data/` into source, tests, docs, commits or PRs.
7. Keep it simple: two packages (`apps/app`, `packages/domain`), no premature abstractions, and an ADR in `docs/decisions.md` for any new dependency or pattern.

## Stack
pnpm workspaces · Vite + React + TS SPA (TanStack Router/Query, Tailwind v4, shadcn/ui, vite-plugin-pwa) · Hono API on Vercel · MCP TS SDK (Streamable HTTP at `/mcp`) · Better Auth (email+password allowlist, OAuth 2.1 provider for MCP) · Neon Postgres + Drizzle · Vitest + fast-check · Playwright + axe.

## Commands
- `pnpm install`
- `pnpm dev`: app plus API locally
- `pnpm lint` · `pnpm typecheck` · `pnpm test` · `pnpm test:e2e` · `pnpm build`
- `pnpm --filter @prato/domain test`: domain tests only
- `pnpm db:generate` / `pnpm db:migrate`: Drizzle migrations (see `/db-migrate`)
- `pnpm check`: lint + typecheck + test, the CI-equivalent gate

## Definition of Done (every backlog item)
- The acceptance criteria in its spec (`docs/specs/NNN-*.md`) are met and demonstrated by tests.
- Tests: unit/property tests for domain logic; contract tests for API/MCP; e2e for user flows touched. Domain coverage stays ≥ 90%.
- `pnpm check` is green; there are no `any`, `@ts-ignore` or skipped tests without a linked issue.
- UI: pt-PT strings in the catalog, keyboard and screen-reader accessible, ≥ 44px tap targets, works at 360px width, axe clean; follows the Design rules checklist in docs/design-system.md.
- Privacy scoping is tested for any data touching a person.
- Docs are updated: backlog status, `docs/progress.md`, an ADR if a decision was made, and `docs/mcp-tools.md` if tools changed.
- Conventional commit messages (`feat:`, `fix:`, `chore:`, `docs:`, `test:`, `refactor:`).

## Git flow
- `main` is protected and only changes through the owner's review of a `develop → main` PR.
- The agent loop works on `feat/NNN-slug` branches → PR into `develop` → auto-merge when CI is green and there are no blocking review findings.
- Never force-push, never push to `main`, never rewrite published history.

## Scope of GitHub actions (hard)
Agents act **only** on `a-sac/prato` and only through branches, PRs, issues, labels and CI runs. Never change repo settings, branch protection, secrets, the account or any other repo. Anything like that is a `/blocker` for the owner. The guard hook enforces this.

## Model routing and escalation
- Specs and security/privacy review for `critical` items: Fable (dedicated allowance), high effort (ADR-025).
- Other planning, specs, security/privacy review: Opus, high effort.
- Implementation, tests, fixes: Sonnet, medium effort. Escalate to Opus when the spec is tagged `critical` (auth/OAuth, MCP auth, migrations, privacy boundaries, nutrition math) or after 2 failed attempts.
- Exploration, triage, docs tidy, changelog: Haiku, low effort.

## When blocked
Run `/blocker` to open a GitHub issue labelled `needs-you` with context, 2–4 options and a recommendation. Then move on to independent work. Only block on: spending money, product direction, irreversible security/data choices, and `critical` specs. Everything else: take the recommended default and log it in `docs/decisions.md`.

## Safety (summary; full text in docs/safety.md)
- Prato is not medical advice. The dietitian plan is the authority: Prato proposes changes and never auto-edits PlanRules.
- Wording is neutral and never shaming. Scores are optional and estimates show their uncertainty.
- Suggestions are never extreme deficits. Athlete targets stay within plan bounds.
