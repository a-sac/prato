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

> Personal data (the dietitian plan, health data, receipts) never lives in this repo. `data/` is gitignored and fixtures are synthetic.

MIT licensed.
