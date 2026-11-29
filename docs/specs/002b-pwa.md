---
id: 002b
slug: pwa
milestone: M0
critical: false        # no auth, no DB, no person data, no nutrition math; build/deploy config and one UI component
deps: [002]
blocked_on: ""
---

# 002b — PWA: manifest, icons, service worker, update flow

## Goal
Make Prato installable to the home screen on iOS Safari and Android Chrome. The installed app must open in standalone mode and load the app shell without a network connection. It must pick up new deploys through an explicit "Atualizar" prompt and never cache API, MCP or person data. Item 014 (the install onboarding step) and 053 (iOS web push, which needs an installed PWA) depend on this. 002a (router, bottom nav, offline state) is being built in parallel, so nothing here depends on the router.

## Acceptance criteria
- [ ] AC1 Manifest. Given `pnpm build`, Then `dist/manifest.webmanifest` exists and `pwaManifest()` returns exactly these fields:
  - `name`, `short_name` and `description` from the catalog (`app.name`, `app.shortName`, `app.description`).
  - `lang: "pt-PT"`, `dir: "ltr"`, `id: "/"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`.
  - `background_color` and `theme_color` equal to the light `--prato-bg`.
  - No `orientation` lock (WCAG 1.3.4).
  - Icons: 192 and 512 `purpose: "any"`, and 512 `purpose: "maskable"`, all `image/png`.
  - A test checks that the colours match `tokens.css` and that no manifest string is hard-coded.
- [ ] AC2 iOS/Android head. Given the built `dist/index.html`, Then it contains:
  - `<link rel="manifest">`, `<link rel="icon">` for `favicon.svg` and `favicon.ico`, and `<link rel="apple-touch-icon" href="/apple-touch-icon-180x180.png">`.
  - `<meta name="apple-mobile-web-app-capable" content="yes">` and `<meta name="mobile-web-app-capable" content="yes">`.
  - `apple-mobile-web-app-title` from the catalog, through the existing `htmlCopy` plugin using a new `%APP_NAME%` placeholder.
  - `apple-mobile-web-app-status-bar-style` set to `default`.
  - `<meta name="color-scheme" content="light dark">`.
  - Two `theme-color` metas: `media="(prefers-color-scheme: light)"` with the light bg and `(prefers-color-scheme: dark)` with the dark bg.
  - Still no inline `<script>` or `<style>` (the existing test stays green).
- [ ] AC3 Icons. Given `apps/app/public/`, Then it holds:
  - `favicon.svg`, a synthetic mark: a cream plate on a herb background, paths only, with no `<text>`, `<image>`, `<script>` or external `href`.
  - Committed PNGs generated from that SVG: `pwa-64x64`, `pwa-192x192`, `pwa-512x512`, `maskable-icon-512x512` (content inside the 80% safe zone), `apple-touch-icon-180x180` (opaque background), plus `favicon.ico`.
  - A test reads each PNG's IHDR and asserts its size.
- [ ] AC4 SW scope. Given the Workbox options from `pwaOptions()`, Then:
  - `navigateFallback` is `index.html`.
  - `navigateFallbackDenylist` rejects every path matching `^/api(/|$)`, `^/mcp(/|$)` and `^/\.well-known/`, while SPA paths (`/`, `/semana`, `/apiario`) still fall back.
  - `runtimeCaching` is absent.
  - `globPatterns` covers only `js, css, html, svg, png, ico, woff2, webmanifest`.
  - `cleanupOutdatedCaches: true`, `skipWaiting: false`, `clientsClaim: false`.
- [ ] AC5 Built SW. Given `pnpm build`, When `smoke-output.ts` runs, Then:
  - `.vercel/output/static/` contains `sw.js`, `workbox-*.js`, `manifest.webmanifest` and every manifest icon.
  - The parsed manifest has `lang === "pt-PT"`.
  - `sw.js` contains the three denylist sources.
  - No precache URL in `sw.js` starts with `api`, `/api`, `mcp` or `/mcp`.
  - Otherwise the build fails.
- [ ] AC6 Headers. Given `buildConfig()`, When `headersFor(path, routes)` merges the matching `continue` header routes, Then:
  - `/sw.js` gets `Cache-Control: no-cache` plus the security headers.
  - `/manifest.webmanifest` gets `Content-Type: application/manifest+json` and `Cache-Control: no-cache`.
  - `/api/health` gets no `Cache-Control` from these routes (the API keeps its own `no-store`).
  - The route order is otherwise unchanged: header routes, then `/api`, then `filesystem`, then the SPA fallback last.
  - `smoke-output.ts` runs the same check against the written `config.json`.
- [ ] AC7 CSP. Given `buildCsp()`, Then it contains `worker-src 'self'` and still has no `unsafe-inline`, `unsafe-eval` or `*`. No other directive changes. `manifest-src 'self'` and `img-src 'self' data:` already cover the manifest and icons.
- [ ] AC8 Update flow. Given a new deploy, When the open app detects a waiting SW (checked on load and on every `visibilitychange` to visible), Then `<PwaUpdate/>` shows a non-modal banner with `pwa.updateAvailable` and two buttons:
  - `pwa.update` calls `updateServiceWorker(true)`, which activates the new SW and reloads.
  - `pwa.later` hides the banner for this page session. The new SW activates once every tab is closed.

  The banner never steals focus and does not appear when there is no update. There is no "offline ready" toast: data is not available offline until 042, so the message would be misleading.
- [ ] AC9 Dev. Given `pnpm dev`, Then no SW is registered (`devOptions.enabled: false`), so HMR and `/api` dev serving are unaffected.
- [ ] Privacy: the SW precaches only hashed build assets, the shell HTML, fonts and icons. It caches no API responses, so no person data ever reaches Cache Storage, and nothing needs clearing on sign-out (011b). Any future runtime caching of `/api` needs a new ADR plus a privacy test. AC4 and AC5 prove the absence.
- [ ] pt-PT copy / a11y:
  - New catalog keys: `app.shortName`, `pwa.updateAvailable` ("Há uma nova versão do Prato."), `pwa.update` ("Atualizar"), `pwa.later` ("Agora não").
  - The banner sits inside a persistent `role="status"` (polite) region, which axe's `region` rule accepts.
  - Buttons are ≥ 44px, keyboard reachable and show the herb focus ring.
  - Text wraps at 360px.
  - axe is clean with the banner visible, in both themes' token classes.
- [ ] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none.
- **API / MCP**: no routes. `scripts/vercel-output.ts`:
  - Add `worker-src` to `cspDirectives`.
  - Add two header routes after the security route: `^/sw\.js$` and `^/manifest\.webmanifest$`.
  - Export a pure `headersFor(path, routes)`, used by the test and the smoke script.
- **DB**: none.
- **PWA config** (`apps/app/src/pwa/options.ts`, imported by `vite.config.ts` and added to `tsconfig.server.json` include):
  - Pure `pwaManifest()` and `pwaOptions(): Partial<VitePWAOptions>`.
  - Options: `registerType: "prompt"`, `injectRegister: false` (registration comes from the hook, so no injected or inline script), `strategies: "generateSW"`, `includeAssets` (favicons and the apple touch icon), the `workbox` block from AC4, and `devOptions.enabled: false`.
  - `THEME = { light, dark }` constants mirror `--prato-bg`. A test ties them to `tokens.css`.
  - Do not use the plugin's `pwaAssets` option: no image processing runs at build time.
- **Icons**:
  - `apps/app/pwa-assets.config.ts` uses `@vite-pwa/assets-generator`'s `minimal2023Preset`, with `images: ["public/favicon.svg"]` and the apple/maskable background set to the light bg.
  - The script `icons` (`pwa-assets-generator`) is run by hand and its output committed.
  - `pnpm-workspace.yaml` `allowBuilds` gets `sharp: false` (sharp uses its prebuilt `@img/*` binaries).
- **UI**:
  - `src/pwa/UpdateBanner.tsx` is presentational: props `{ visible, onUpdate, onLater }`, Tailwind tokens only, fixed at `bottom: calc(env(safe-area-inset-bottom) + var(--prato-nav-h, 0px) + 8px)`. 002a's layout sets `--prato-nav-h` to the BottomNav height.
  - `src/pwa/PwaUpdate.tsx` wires `useRegisterSW` from `virtual:pwa-register/react` and registers the `visibilitychange` listener in `onRegisteredSW`, removing it on unmount.
  - `PwaUpdate` is mounted in `src/main.tsx` as a sibling after `<App/>`, with no router dependency. If 002a rewrites `main.tsx`, it stays a sibling after the router provider. Keeping it last in the DOM keeps the skip link first in focus order.
- **Types / test wiring**:
  - Add `"vite-plugin-pwa/react"` to the `types` in `apps/app/tsconfig.json`.
  - `vitest.config.ts` aliases `virtual:pwa-register/react` to `src/test/pwa-register-stub.ts`, a controllable fake hook.
- **Files to touch** (about 500 lines, excluding PNG/ICO output and the lockfile):
  - `apps/app/`: `package.json` (`vite-plugin-pwa` ≥ 1.3.0, which declares Vite 8 support; `@vite-pwa/assets-generator`; `icons` script), `vite.config.ts`, `vitest.config.ts`, `tsconfig.json`, `tsconfig.server.json`, `index.html`, `pwa-assets.config.ts`, `public/*`.
  - `apps/app/src/`: `main.tsx`, `i18n/pt-PT.ts`, `pwa/{options.ts,options.test.ts,UpdateBanner.tsx,PwaUpdate.tsx,PwaUpdate.test.tsx,icons.test.ts}`, `test/pwa-register-stub.ts`.
  - `apps/app/scripts/`: `vercel-output.ts`, `vercel-output.test.ts`, `smoke-output.ts`.
  - Root: `pnpm-workspace.yaml`.
  - Docs: `docs/decisions.md` (ADR), `docs/design-system.md` (icon mark, UpdateBanner, `--prato-nav-h`), `docs/backlog.md`, `docs/progress.md`.
- **ADR** (next free number, lands in this PR): "PWA via vite-plugin-pwa".
  - Workbox `generateSW` in prompt mode, with precache only and no runtime caching.
  - The navigation fallback denylist is `/api`, `/mcp` and `/.well-known`.
  - Offline data comes later through the IndexedDB queue (ADR-007), not through SW caches.
  - Icons are generated once from a synthetic SVG and committed.
  - No offline-ready toast.
  - `sw.js` and the manifest are `no-cache`.
  - New dependencies: `vite-plugin-pwa` (brings in workbox-build and workbox-window) and `@vite-pwa/assets-generator` (dev, sharp).

## Test plan
- **Property tests** (fast-check, `options.test.ts`):
  - For any path built from `/api`, `/mcp` or `/.well-known/` plus arbitrary URL-safe segments and an optional query, the denylist matches.
  - For any path whose first segment is not `api`, `mcp` or `.well-known` (including prefixes such as `apix`, `mcpx`), no denylist regex matches.
- **Unit**:
  - `options.test.ts`: AC1 (manifest shape, catalog strings, colours versus `tokens.css`), AC4 and AC9.
  - `icons.test.ts`: AC3 (PNG IHDR sizes, SVG has no forbidden elements).
  - `vercel-output.test.ts`: AC6 `headersFor` cases, updated route-order assertions, AC7.
- **Component**: `PwaUpdate.test.tsx` uses the stub.
  - No banner when `needRefresh` is false.
  - The banner appears when the stub flips it, and focus is not moved.
  - "Atualizar" calls `updateServiceWorker(true)`.
  - "Agora não" hides the banner.
  - A `visibilitychange` to visible calls `registration.update()`, and the listener is removed on unmount.
  - axe passes with the banner visible inside a `<main>` page.
- **Build check**: `smoke-output.ts` covers AC2 (head tags in `static/index.html`), AC5 and AC6 against the real output. It runs on every `pnpm build`, CI included.
- **Manual (PR checklist)**: on the develop preview, run `curl -I` on `/sw.js` and `/manifest.webmanifest`. Chrome DevTools Application tab should show the manifest valid and the app installable. On iOS Safari, Add to Home Screen should open standalone with the right icon and title (the owner verifies if Deployment Protection blocks automation). After a second deploy, the banner should appear and "Atualizar" should reload into the new version.
- **E2E**: none here. Playwright SW/installability checks join 003's preview smoke.

## Out of scope
- Web push and notification permission (053).
- The install-to-home-screen onboarding UI and the `beforeinstallprompt` capture (014).
- Offline data and the IndexedDB queue (042), and the offline banner (002a).
- iOS splash images (`apple-touch-startup-image`), manifest `shortcuts` and `screenshots`, and long-lived `immutable` caching for `/assets/*`.

## Risks / notes
- **OAuth navigations** (`/api/auth/*`, 011/013) and `/.well-known/oauth-*` discovery are top-level navigations. If they were not denylisted, the SW would answer them with `index.html` and break sign-in and the claude.ai connector. AC4's property test guards this. Any new server-owned top-level path must be added to the denylist in the same PR.
- **Header override on static files**: if Vercel ignores `Content-Type` in a `continue` route for `.webmanifest`, keep `Cache-Control` and accept Vercel's inferred type, as long as `curl -I` shows `application/manifest+json`. Record the outcome in the PR.
- **sharp/allowBuilds**: if `pwa-assets-generator` fails with `sharp: false`, set it to `true` and note this in the ADR. Builds never run it.
- **Stuck clients**: with `skipWaiting: false`, a user who always taps "Agora não" stays on the old shell until every tab is closed. That is acceptable because the API stays backward-compatible per expand-only migrations (010).
- **iOS** reads `display` from the manifest (16.4+) but still uses `apple-touch-icon` for the home screen icon. Transparent PNGs render black on iOS, so the apple icon must be opaque.
