---
id: 002
slug: app-shell
milestone: M0
critical: false        # no auth, no DB, no person data, no nutrition math; deploy config only
deps: [001]
blocked_on: ""
---

# 002 — App shell foundation: Vite React + Tailwind v4 tokens + i18n + Hono `/api/health` on Vercel

The full backlog item (shell + nav + PWA + server stub + deploy) is about 1,100 changed lines, so it is split into three items. **002** (this spec) covers the build and deploy foundation. **002a** covers the router, the bottom nav (Hoje/Semana/Compras/Eu), the placeholder screens and the shell states. **002b** covers the PWA (manifest, icons, service worker). The split is recorded in `docs/backlog.md`.

## Goal
Get the Vercel project (already imported, root directory `.`, currently failing) green from this PR, with a real SPA and a real API function, and no dashboard changes. Every later UI item then starts from the correct tokens, fonts, i18n catalog and lint guards, and every API item starts from a deployed Hono app that is bundled with `@prato/domain`. This is the deployment topology that 010–013 rely on.

## Acceptance criteria
- [ ] AC1 — Given a fresh clone, When `pnpm install --frozen-lockfile && pnpm check` runs, Then it exits 0. The app `build` script runs, in order: typecheck (`tsconfig.json` + `tsconfig.server.json`) → `vite build` → `node scripts/vercel-output.ts` → `node scripts/smoke-output.ts`.
- [ ] AC2 — Given `pnpm build`, Then `<repo>/.vercel/output/` contains `config.json` (`version: 3`), `static/index.html` plus hashed assets, and `functions/api.func/{index.mjs,.vc-config.json}`. The function config is exactly `{ runtime: "nodejs24.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false, supportsResponseStreaming: true }`. The script deletes only `.vercel/output/`, so `.vercel/repo.json` and `.vercel/project.json` survive.
- [ ] AC3 — Given the built output, When `smoke-output.ts` imports `functions/api.func/index.mjs`, serves it on an ephemeral port with `node:http` and sends `GET /api/health`, Then it gets 200 `application/json` with `{ status: "ok", domain: "ok", commit: <string> }`. Otherwise the build fails. This proves that `@prato/domain` and `hono` are bundled into a working function.
- [ ] AC4 — Given `config.json` routes, Then the order is: `^/api(?:/.*)?$` → `/api`, then `{ handle: "filesystem" }`, then `^/.*$` → `/index.html`. A unit test asserts that no route sends `/api/*` to `index.html` and that the SPA fallback comes last.
- [ ] AC5 — Given the Hono app (`createApp({ commit })`), When it receives `GET /api/health`, Then it responds 200 with the AC3 body and `cache-control: no-store`. `domain` is `"ok"` iff `nextFloat(seedRng(1))[0]` is in [0, 1). An unknown `/api/*` path returns 404 `{ error: "not_found" }` as JSON, not HTML. A thrown error returns 500 `{ error: "internal" }` with no stack trace or message in the body.
- [ ] AC6 — Given the Vercel Git integration, When this PR's branch is pushed, Then the Vercel deployment status on the PR is success and no project setting was changed. Runtime checks (`/api/health` JSON, `/` and `/qualquer/rota` serving the SPA, `/api/nope` returning a JSON 404) go in the PR checklist. They are verified with `curl` if the preview is public, or by the owner if Deployment Protection is on.
- [ ] AC7 — Given `vercel.json`, Then it sets `framework: null`, `installCommand: "npx --yes pnpm@<v> install --frozen-lockfile"` and `buildCommand: "npx --yes pnpm@<v> --filter @prato/app build"`. A unit test asserts that `<v>` equals the version in the root `packageManager` field. Without the pin, Vercel infers pnpm 9/10 from lockfile 9.0.
- [ ] AC8 — Given `pnpm dev`, When the developer opens `http://localhost:5173/` and `/api/health`, Then Vite serves the SPA and `@hono/vite-dev-server` serves the same `createApp` for `/api/*` only, in one process. Verified manually in the PR.
- [ ] AC9 — Given `apps/app/src/styles/tokens.css`, Then every token in `docs/design-system.md` (plus a new `--prato-on-primary`) is defined for light (`:root`) and dark (`@media (prefers-color-scheme: dark)`). A test parses the file and checks WCAG contrast in both themes:
  - ≥ 4.5 for ink and ink-muted on bg, surface and surface-2; primary on bg and surface; on-primary on primary.
  - ≥ 3 for primary (focus ring) on bg.
- [ ] AC10 — Given `index.css`, Then Tailwind v4 exposes the design tokens as utilities (`bg-bg`, `bg-surface`, `bg-surface-2`, `text-ink`, `text-ink-muted`, `bg-primary`, `text-on-primary`, `bg-tomato`, `bg-butter`, `border-line`, `text-success`, `text-warning`), the radii (`rounded-card` 16, `rounded-input` 12, chips 999), the type scale (12–34) and the fonts (`font-display` Fraunces 600 / lh 1.15, `font-sans` Figtree / lh 1.45). shadcn's semantic variables (`--background`, `--foreground`, `--card`, `--muted`, `--muted-foreground`, `--primary`, `--primary-foreground`, `--accent`, `--border`, `--input`, `--ring`, `--destructive`) alias the `--prato-*` tokens. shadcn `--accent` maps to surface-2 (hover); tomato is only available as `tomato`.
- [ ] AC11 — Given any element, When it receives keyboard focus, Then `:focus-visible` shows a 2px herb outline with a 2px offset. Under `prefers-reduced-motion: reduce`, transitions and animations are effectively disabled.
- [ ] pt-PT copy:
  - All copy comes from `src/i18n/pt-PT.ts` through `t(key, vars?)`. `index.html` gets `lang="pt-PT"`, plus `<title>` and meta description from the catalog via a small `transformIndexHtml` plugin.
  - A lint rule (`no-restricted-syntax` on `apps/app/src/**/*.tsx`, tests excluded) fails on non-whitespace `JSXText` and on string literals in `aria-label`, `title`, `placeholder` and `alt`. A lint test proves both cases.
- [ ] a11y: the temporary landing (`App.tsx`) renders one `<main>` with an `h1` (`app.name`) and a tagline. axe-core finds no violations in jsdom (`color-contrast` is covered by AC9 instead). The viewport meta includes `viewport-fit=cover`.
- [ ] Privacy: N/A. There is no person data. `/api/health` exposes only the status, a short commit SHA and the domain check; no env values or headers are echoed. The diff contains no `data/` or `.env*` files.
- [ ] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none. Only the existing `seedRng`/`nextFloat` are consumed.
- **API**: `apps/app/server/app.ts` exports `createApp(opts: { commit: string }): Hono`, with `basePath('/api')`, `GET /health`, and JSON `notFound`/`onError` handlers.
  - `server/vercel.ts` reads `VERCEL_GIT_COMMIT_SHA` (first 7 characters, or `"dev"`) and exports `getRequestListener(app.fetch)` from `@hono/node-server`. This is the only file that touches `process.env`.
  - `server/dev.ts` is the dev entry for `@hono/vite-dev-server`, with `exclude: [/^(?!\/api(\/|$))/]`.
  - Server relative imports use explicit `.js` extensions.
- **Deploy**: we use Build Output API v3 and do not rely on zero-config `api/` detection, which does not work well with pnpm symlinks, ESM and the source-only `@prato/domain`.
  - `apps/app/scripts/vercel-output.ts` (Node 24 type-stripping, erasable syntax only) exports pure `buildConfig()` and `funcConfig()` for the tests.
  - When run, it removes `.vercel/output`, copies `dist/` to `static/`, and esbuild-bundles `server/vercel.ts` into `functions/api.func/index.mjs` (`platform: node`, `format: esm`, `target: node24`, `bundle: true`).
  - It writes `config.json` and `.vc-config.json`.
  - `vercel.json` at the root sets only `$schema`, `framework`, `installCommand` and `buildCommand` (AC7).
- **DB**: none.
- **UI**:
  - `index.html` and `src/main.tsx` import the fonts (`@fontsource-variable/fraunces` and `@fontsource-variable/figtree`, wght axis, latin + latin-ext only) and `index.css`, then render `<App/>`.
  - `src/i18n/pt-PT.ts` holds an `as const` nested catalog (`app.name`, `app.tagline`, `app.description`). `src/i18n/index.ts` provides `t()`, typed on dotted leaf keys, with `{var}` interpolation. A missing var throws.
  - shadcn: `pnpm dlx shadcn@latest init` creates `components.json` (CSS variables, aliases `@/components`, `@/lib`) and `src/lib/utils.ts` (`cn`). No components are added yet; 002a adds Button and the rest.
  - `@/` resolves to `apps/app/src` in Vite, Vitest and tsconfig.
  - Theme: system light/dark only. A manual toggle is out of scope (later item under Eu → settings).
- **Lint** (`eslint.config.js`):
  - Add `eslint-plugin-react-hooks` (recommended) and `eslint-plugin-jsx-a11y` (strict) for `apps/app/src/**/*.tsx`, plus the i18n literal rule.
  - Ignore `dev-dist/**`.
  - Generated `src/components/ui/**` gets no blanket disables. Any override there must be rule-specific with a reason and may never disable `no-explicit-any` or `ban-ts-comment`.
- **Config files**:
  - `apps/app/tsconfig.json` (src: DOM, `jsx: react-jsx`, `types: ["vite/client"]`, paths `@/*`).
  - `apps/app/tsconfig.server.json` (`server/**`, `scripts/**`, `vite.config.ts`, `vitest.config.ts`, `types: ["node"]`).
  - `vitest.config.ts` uses jsdom for `src/**/*.test.{ts,tsx}` and node for `server/**` and `scripts/**` (Vitest `projects`).
- **Files to touch** (about 560 lines, lockfile excluded):
  - Root: `vercel.json`, `package.json` (`dev` script), `eslint.config.js`.
  - `apps/app/`: `package.json`, `index.html`, `vite.config.ts`, `vitest.config.ts`, both tsconfigs, `components.json`.
  - `apps/app/src/`: `main.tsx`, `App.tsx`, `App.test.tsx`, `index.css`, `styles/tokens.css`, `styles/tokens.test.ts`, `i18n/pt-PT.ts`, `i18n/index.ts`, `i18n/i18n.test.ts`, `lib/utils.ts`, `test/i18n-lint.test.ts`.
  - `apps/app/server/`: `app.ts`, `app.test.ts`, `vercel.ts`, `dev.ts`.
  - `apps/app/scripts/`: `vercel-output.ts`, `vercel-output.test.ts`, `smoke-output.ts`.
  - Delete `apps/app/src/index.ts` and `apps/app/src/workspace.test.ts`; AC3 and `server/app.test.ts` now prove the domain link.
  - Docs: `docs/decisions.md` (ADR-011), `docs/design-system.md` (`--prato-*` names, `--on-primary`, a contrast note: herb text is not used on oat, and tomato is not used as small text in light), `docs/backlog.md`, `docs/progress.md`.
- **ADR-011 (lands in this PR)**:
  - Deploy through Build Output API v3, generated by the app build: Hono is bundled by esbuild behind a `@hono/node-server` request listener, and pnpm is pinned through `npx` in `vercel.json`.
  - `@hono/vite-dev-server` for local dev.
  - Tailwind v4 CSS-first `@theme` over `--prato-*` tokens, with shadcn variables as aliases.
  - Self-hosted Fontsource variable fonts (offline, no third-party font CDN).
  - In-house typed `t()` with no i18n library (single locale).
  - System-only dark mode for now.
  - New dependencies: react, react-dom, vite, @vitejs/plugin-react, tailwindcss, @tailwindcss/vite, hono, @hono/node-server, @hono/vite-dev-server, esbuild, clsx, tailwind-merge, @fontsource-variable/{fraunces,figtree}, jsdom, @testing-library/{react,jest-dom}, axe-core, fast-check, @types/node, eslint-plugin-react-hooks, eslint-plugin-jsx-a11y.

## Test plan
- **Property tests** (fast-check, `i18n.test.ts`):
  - For any vars record of strings or numbers, `t` replaces every `{k}` with `String(v)` verbatim, leaves no supplied placeholder behind, and is idempotent for keys without placeholders.
  - A missing var throws.
  - Every catalog leaf is a non-empty, trimmed string.
  - An unknown key is a type error (`@ts-expect-error` with a description).
- **Contract tests**:
  - `server/app.test.ts` covers AC5 through `app.request()`: health body and headers, JSON 404, and a 500 from a test-only throwing route on a fresh app with no leaked message.
  - `scripts/vercel-output.test.ts` covers AC2's function config, AC4 route order and AC7 pnpm pin parity.
  - `smoke-output.ts` covers AC3 on every `pnpm build`, which includes CI.
- **Component/unit**:
  - `App.test.tsx` checks the landmark/h1 text from the catalog and runs axe-core.
  - `tokens.test.ts` covers AC9.
  - `i18n-lint.test.ts` runs `lintText` with JSX that has literal text or `aria-label="x"` and expects errors, and a `t()` version and expects 0 errors.
- **Manual (in the PR)**:
  - The `pnpm check` output.
  - `ls -R .vercel/output`.
  - `curl` of dev `/api/health`.
  - The Vercel deployment status, plus the preview checks from AC6.
- **E2E**: none. Playwright + axe in a browser on the preview is 003.

## Out of scope
- 002a: TanStack Router/Query, BottomNav, the Hoje/Semana/Compras/Eu placeholders, loading/empty/error/offline/404 states, skip link, per-route titles, the 360px layout check.
- 002b: vite-plugin-pwa, manifest, icons, service worker (`navigateFallbackDenylist: [/^\/api/]`, `sw.js` no-cache header route).
- 003: Playwright/axe CI and the Deployment Protection bypass for automation.
- Auth, DB, MCP, region pinning near Neon (010), the `/dev/ui` catalogue, the dark-mode toggle.

## Risks / notes
- **Vercel ignores `.vercel/output` or the npx pnpm pin fails**: first try `framework: "vite"` and `outputDirectory: "apps/app/dist"` with a root `api/index.ts` that re-exports the listener (one retry). If the deployment is still red, open a `/blocker` asking the owner to set, in Project → Settings → Build and Deployment: Framework Preset "Other", Root Directory empty, all Build/Install/Output overrides off. If pnpm is the cause, also ask for env `ENABLE_EXPERIMENTAL_COREPACK=1`. Do not merge a red deploy.
- **Preview protection**: Vercel previews may require a Vercel login. AC6 relies only on the deployment status. 003 will need a "Protection Bypass for Automation" secret, which is an owner action.
- **The function sees the original URL after the `/api` rewrite.** `basePath('/api')` depends on this, and AC3/AC6 confirm it.
- **esbuild must bundle everything**: there must be no `external` imports. If a future dependency ships native or CJS-only code, add a `createRequire` banner then, not now.
- **Production branch is `main`**: production deploys only happen on the owner's milestone merge. `develop` and `feat/*` get preview deploys.
