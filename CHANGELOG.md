# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.5.0 — 2026-12-12

### Features
- Semana: generate the first week, see it, approve it, and undo; each person sees their own personal meals and the shared meals (030, 030b, 033a–c, 031)
- Receitas: recipe list and detail screens, add and edit screens, recipe details (equipment, tags, notes, source, step order, weight per unit), remove with undo and restore (026b–f, 026d)
- Receitas: food autocomplete in recipe ingredients, with catalog matches marked as "Do catálogo · contém" (026h)
- Rotina da casa: who cooks, cooking rhythm, this week, holidays and absences, and recurring events (029c–h)
- Eu: usual portion (Porção habitual, 031b), "Como sobras reaquecidas" preference (032b), and supplements storage (025f)
- Plano: plan import storage and strict parser (022a), plan rules import prompt and tool (022b), plan review with activate and discard (023a–d), and the plan editor for daily targets and general settings (023e)
- Claude connector: supplements through the `log` tool and supplement digest (025h); recipes tool with add, search and get, plus the adicionar-receitas prompt (035a1–3)
- Install-to-home-screen hint (014a) and dropping a revoked connection from the list even if the refresh fails (014b)

### Shopping groundwork (not yet visible in the app)
- Grocery aggregation domain, week demand totals and grocery reference data: packs, aisles, cooked factors (040a–c)
- Product catalog domain, reference content and validator (041a–b), and household products API (041c)

### Fixes
- Grocery lines with unconverted demand are flagged instead of silently totalled (#111)
- Review follow-ups for recipe autocomplete, rotina da casa and plan review (#90, #93, #119); "Pouco tempo" switch label (#82)

### Docs
- Specs and ADRs for Semana, Receitas, Rotina da casa, Plano, Compras, Hoje, meal logging, leftovers and the MCP usage split (ADR-067 to ADR-094)
- Progress and backlog updates for each merged item

### Not yet
- Hoje, Compras, and meal logging are awaiting approval; Bimby recipe import (026g) and plan review follow-up (023f) are not included
- INSA food data is not yet included (#88)

## 0.2.0 — M0 + M1 (part 1) — 2026-12-03

### Features
- Sign up, sign in and sign out: Criar conta, Entrar and Eu → Conta sign-out, with an email and password allowlist (011, 011b, 011d)
- Feedback states (danger, warning, success, info) and clearer form errors, with a design rules checklist (#50, 002c)
- Create a household and accept an invite (012c); the invite link screen (012e) is not yet included
- Visibility preferences per category, with diet data private by default and shareable by its owner (012b, 012d)
- Household context read and write API (029, 029a, 029b)
- Recipe repertoire API (026a) and recipe model (026)
- Planner domain: generateWeek, personal slots planning, per-person servings (030–030b, 031)
- Plan rules versioning (020, 020a), food catalog model (021) and derived and estimated targets (025a, 025b)
- MCP OAuth 2.1 authorization server (013), consent screen and sign-in continuation (013a), `/mcp` endpoint with bearer auth, rate limit and context tool (013b), and a Claude connections list and revoke API (013c)

### Security & privacy
- Session context, origin guard and person link (011a)
- Sign-in screen with session guard and safe `next` redirect (011b)
- Household privacy core with scoped DB access (012)
- Peer reads gated by category (012d); MCP tools scoped to the OAuth user (013, 013b)

### Fixes
- Use `replaceAll` in the db-boundary selector template (CodeQL incomplete sanitization) (#43)

### Docs
- Design rules checklist, ADR-057 component library (shadcn/ui on React Aria) and UI polish pass (002c)
- Owner approvals for specs 011–013 and ADR-033 (diet data private by default), ADR-063 (split of 012c/012e/012f)
- Specs and backlog updates for each merged item, plus the PRD north star and priorities

### Chores/CI
- Route critical specs and critical security review to Fable (ADR-025)
- Hold auto-merge on open critical or security findings; treat an empty reviewer result as unreviewed
- Feature workflow treats sandbox EPERM and local WebKit launch as environmental
- Make the long-email account e2e deterministic on webkit (#56)
- Dependency bumps: vite-plugin-pwa 2.0.0 and the GitHub Actions group

### Not yet
- Partner invite link screen (012e), sharing switches screen (012f), connector guide screen (014)

## M0 — Setup (2026-11-29)

### Features
- Toolchain and workspace scaffold with strict TypeScript, lint, tests, pre-commit hooks and a domain purity guard (#6)
- App shell: Vite React SPA, Tailwind design tokens, pt-PT copy catalog and a Hono `/api/health` endpoint deployed on Vercel (#9)
- Shell navigation with a bottom nav (Hoje, Semana, Compras, Eu) and loading, empty, error, offline and not-found states (#13)
- Installable PWA with manifest, icons, a precache-only service worker and an update banner (#15)

### Fixes
- Accessibility fixes for focus and live regions in the shell states (#14)
- Ignore service worker update rejections while offline (#16)

### CI
- Playwright and axe end-to-end gate, plus the output server and CI workflows (#17)
- Skip CodeQL until app code exists
- Exclude harness scripts from CodeQL
- Fix job-level `hashFiles` and bump action major versions

### Chores
- Restrict agents to the prato repo; no account or settings changes

### Docs
- Flexible day-to-day adjustments decision (ADR-009, backlog 037–038)
- Specs and backlog for 001–003 and critical specs 010–013 and 020 (awaiting approval: #7, #8, #10, #11, #12)
