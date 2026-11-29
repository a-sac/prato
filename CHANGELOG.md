# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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
