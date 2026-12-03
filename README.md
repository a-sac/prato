# Prato 🍽️

A personal, phone-first meal-planning companion for a two-person household (UI in pt-PT).

What it does:
- turns a dietitian's plan into realistic weekly plans built mostly from dishes you already cook
- builds one shared shopping list with an estimated cost per supermarket
- learns from what you actually eat
- connects to your own Claude via a remote MCP server

- **Product**: [docs/PRD.md](docs/PRD.md) · **Backlog**: [docs/backlog.md](docs/backlog.md) · **Decisions**: [docs/decisions.md](docs/decisions.md) · **Safety**: [docs/safety.md](docs/safety.md)
- **Stack**: Vite + React PWA · Hono API on Vercel · MCP (Streamable HTTP + OAuth 2.1) · Neon Postgres + Drizzle · Better Auth · Vitest/fast-check · Playwright
- **Built by** an autonomous Claude Code multi-agent harness: see [docs/RUNBOOK.md](docs/RUNBOOK.md) and [`.claude/`](.claude).

## Database

Drizzle schema in `apps/app/server/db/schema.ts`; migrations in `server/db/migrations/` are generated, committed and never edited (expand-only, see ADR-023).

- `pnpm db:generate`: generate a migration from schema changes (`--name <slug>` via `pnpm --filter @prato/app db:generate --name <slug>`).
- `pnpm db:check`: `drizzle-kit check` plus the expand-only/append-only gate (`--base <ref>`, default `origin/develop`).
- `pnpm db:migrate`: the guarded migrate step (spec 010a). It prints `db:migrate skip` everywhere except Vercel builds of `develop` (preview) and `main` (production), where it is the last build step and applies committed migrations over the direct Neon URL.
- Tests run on in-memory PGlite (`server/db/test/pglite.ts`); no database URL or credentials are used locally or in CI. Locally `/api/health` reports `db: "unconfigured"`.

> Personal data (the dietitian plan, health data, receipts) never lives in this repo. `data/` is gitignored and fixtures are synthetic.

MIT licensed.
