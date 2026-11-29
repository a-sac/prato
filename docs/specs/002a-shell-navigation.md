---
id: 002a
slug: shell-navigation
milestone: M0
critical: false        # UI shell only: no auth, no DB, no person data, no nutrition math
deps: [002]
blocked_on: ""
---

# 002a — Shell navigation: TanStack Router/Query, bottom nav, placeholder screens, shell states

## Goal
Replace the temporary landing (`App.tsx`) with the real app frame: four tabs (Hoje · Semana · Compras · Eu) behind a bottom nav, shared loading/empty/error/offline/404 states and a skip link, all in pt-PT, accessible and usable one-handed at 360px. Every later screen (011b sign-in, 012+ features) then plugs into one router, one QueryClient and one set of state components instead of inventing its own. 011b adds the auth guard on the pathless `_app` layout route defined here.

## Acceptance criteria
- [ ] AC1 — Given `/`, When the app loads, Then the router redirects (replace) to `/hoje`. Given `/hoje`, `/semana`, `/compras` or `/eu`, Then that screen renders inside the shell with exactly one `<main id="conteudo">`, one `h1` (the tab name from the catalog) and the bottom nav.
- [ ] AC2 — Given any tab, Then the bottom nav is a `<nav>` landmark with `aria-label={t('nav.label')}`, contains 4 links in the order Hoje, Semana, Compras, Eu (visible text label + `aria-hidden` icon), and exactly the active one has `aria-current="page"`. Clicking a link navigates client-side (no full reload) and moves `aria-current`.
- [ ] AC3 — Given a client-side navigation (not the first load), Then focus moves to the new screen's `h1` (`tabIndex={-1}`) and `document.title` becomes `t('shell.pageTitle', { page })`, e.g. "Semana · Prato". On first load, focus is not moved but the title is still set.
- [ ] AC4 — Given keyboard use, When the user presses Tab first on any page, Then the first focusable element is the skip link `t('shell.skipToContent')`, visually hidden until focused; activating it moves focus to `#conteudo` (`tabIndex={-1}`). All nav links are reachable with Tab and show the 2px herb `:focus-visible` ring from 002.
- [ ] AC5 — Given an unknown path (e.g. `/qualquer/rota`), Then the root `notFoundComponent` renders a `<main id="conteudo">` with `h1` `t('notFound.title')`, a body line and a link `t('notFound.back')` to `/hoje`. No bottom nav; no auth-dependent content (011b keeps it public).
- [ ] AC6 — Given a route loader that throws, Then `defaultErrorComponent` renders `ErrorState` inside the shell (nav still usable) with `role="alert"`, `t('states.error.title')`, `t('states.error.body')` and a `t('states.error.retry')` button. The thrown message and stack are never rendered (safety rule 10: errors must not leak data). When retry is pressed and the loader then succeeds, Then the screen renders.
- [ ] AC7 — Given a route whose loader is pending longer than `defaultPendingMs` (1000 ms), Then `LoadingState` renders: `role="status"`, `aria-live="polite"`, text `t('states.loading')`, a decorative skeleton (`aria-hidden`) whose pulse is disabled by the existing `prefers-reduced-motion` rule.
- [ ] AC8 — Given each placeholder tab, Then it renders `EmptyState` (title + body from `screens.<tab>.empty*`, optional action slot) with neutral wording that promises nothing not yet built (safety rule 6).
- [ ] AC9 — Given `onlineManager.setOnline(false)` (TanStack Query, single source of truth for connectivity), Then an `OfflineBanner` with `role="status"` and `t('states.offline')` appears at the top of every screen including 404; when back online it disappears. It uses `bg-surface-2 text-ink` + `border-line` + icon (not colour alone; never butter/tomato backgrounds, which fail contrast with dark-mode ink).
- [ ] AC10 — Layout at 360px: nav is fixed to the bottom, `bg-surface border-t border-line`, a 4-column grid; each link is the full cell, `min-h-11 min-w-11` (≥ 44px) with `pb-[env(safe-area-inset-bottom)]` on the nav; `<main>` has bottom padding ≥ nav height so content is never covered; labels never truncate (longest label "Compras" fits ≥ 90px cells). Active = `text-primary font-semibold`, inactive = `text-ink-muted` (both pairs on surface are covered by `tokens.test.ts`). Unit test asserts the classes; 003's Playwright checks 360×640 for overflow.
- [ ] AC11 — Given the router module, Then the four tabs are children of a pathless layout route with id `_app` (route ids `/_app/hoje`, …), `RouterContext` is `{ queryClient: QueryClient }` created with `createRootRouteWithContext`, and the router is built by a factory `createAppRouter({ history?, queryClient })`. 011b adds `beforeLoad` to `_app` and its public routes as siblings, without restructuring.
- [ ] AC12 — No CSP relaxation: `cspDirectives` is unchanged, and `smoke-output.ts` additionally fails the build if `.vercel/output/static/index.html` contains an inline `<script>` (no `src`) or a `<style>` element. No eval-based or inline-injecting libraries are added (no router devtools in the bundle).
- [ ] pt-PT copy: every new string lives in `src/i18n/pt-PT.ts` (keys: `nav.{label,today,week,shopping,me}`, `shell.{skipToContent,pageTitle}`, `states.{loading,offline}`, `states.error.{title,body,retry}`, `notFound.{title,body,back}`, `screens.{today,week,shopping,me}.{emptyTitle,emptyBody}`). Informal "tu", pt-PT vocabulary ("ecrã", "ligação"), e.g. `states.offline` = "Sem ligação à internet. Algumas informações podem não estar atualizadas.", `shell.pageTitle` = "{page} · Prato". The i18n lint rule stays green with no new disables.
- [ ] a11y: axe-core (jsdom, `color-contrast` off as in 002) finds no violations for each tab, the 404 screen, `ErrorState`, `LoadingState` and the shell with `OfflineBanner` shown. Landmarks: one `main`, one `nav` per page; heading order starts at `h1`.
- [ ] Privacy: N/A. No person data, no fetches; placeholders are static. The diff contains no `data/` or `.env*` files.
- [ ] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none.
- **API / MCP**: none. Hono app untouched.
- **DB**: none.
- **UI** (new files under `apps/app/src/`):
  - `router.tsx`: `RouterContext`, `rootRoute` (`createRootRouteWithContext<RouterContext>()`, component = `RootLayout`, `notFoundComponent: NotFound`), `appLayoutRoute` (`id: '_app'`, component `AppLayout`), tab routes `/hoje` `/semana` `/compras` `/eu`, index `/` with `beforeLoad: () => { throw redirect({ to: '/hoje', replace: true }) }`. Exports `routerDefaults` (`defaultPendingComponent: LoadingState`, `defaultErrorComponent: RouteError`, `defaultPendingMs: 1000`, `defaultPendingMinMs: 300`, `defaultPreload: 'intent'`, `defaultPreloadStaleTime: 0`, `scrollRestoration: true`) and `createAppRouter({ history, queryClient })`. `declare module '@tanstack/react-router' { interface Register { router: AppRouter } }`. Code-based routes: no file-based router plugin, so `vite.config.ts` is not touched (002b owns it).
  - `lib/query-client.ts`: `createQueryClient()` with `queries: { staleTime: 30_000, retry: 1 }`. No fetch wrapper yet (later items add it when they first call `/api`).
  - `lib/use-online.ts`: `useOnline()` = `useSyncExternalStore(onlineManager.subscribe, () => onlineManager.isOnline())`. No parallel `navigator.onLine` listener.
  - `shell/RootLayout.tsx` (SkipLink + OfflineBanner + `<Outlet/>`), `shell/AppLayout.tsx` (`<main id="conteudo" tabIndex={-1}>` + `<Outlet/>` + `BottomNav`; focus-on-navigate effect keyed on `useRouterState` pathname, skipping the first render), `shell/BottomNav.tsx` (items array `{ to, labelKey, Icon }` mapped to TanStack `Link`, which sets `aria-current="page"`), `shell/SkipLink.tsx`, `shell/Screen.tsx` (`<Screen title>`: renders the `h1 tabIndex={-1}` and sets `document.title`).
  - `components/states.tsx`: `LoadingState`, `EmptyState({ title, body, action? })`, `ErrorState({ onRetry })`, `OfflineBanner`; `RouteError` adapts `ErrorComponentProps` to `ErrorState` with retry = `router.invalidate()`. Plain `<button>` styled with tokens (`min-h-11 rounded-input bg-primary text-on-primary`); shadcn `Button` waits for the first form (011b).
  - `screens/{Hoje,Semana,Compras,Eu}.tsx` placeholders (`Screen` + `EmptyState`) and `screens/NotFound.tsx`.
  - `main.tsx`: `QueryClientProvider` + `RouterProvider` with browser history. Delete `App.tsx` and `App.test.tsx` (their checks move into `shell.test.tsx`).
  - Icons: `lucide-react` (`Sun` Hoje, `CalendarDays` Semana, `ShoppingBasket` Compras, `User` Eu, `WifiOff` banner), always `aria-hidden`, imported per icon (tree-shaken).
- **Dependencies**: `@tanstack/react-router`, `@tanstack/react-query`, `lucide-react`; dev: `@testing-library/user-event` (real Tab/focus behaviour). Latest stable, per ADR-010. ADR (next free number, lands in this PR): code-based TanStack Router with a pathless `_app` layout as the auth-guard hook; TanStack Query `onlineManager` as the connectivity source of truth; lucide-react as the icon set (shadcn default); pt-PT path names (`/hoje`, `/semana`, `/compras`, `/eu`).
- **Files to touch** (about 560 changed lines incl. tests): the `src/` files above, `src/i18n/pt-PT.ts`, `apps/app/package.json`, `pnpm-lock.yaml` (excluded from the count), `scripts/smoke-output.ts`; tests `src/shell/shell.test.tsx`, `src/components/states.test.tsx`; docs `docs/decisions.md`, `docs/backlog.md`, `docs/progress.md`.

## Test plan
- **Property tests**: none new (no domain logic). Existing `i18n.test.ts` properties cover the new catalog leaves (non-empty, trimmed); add one case that `t('shell.pageTitle', { page })` contains `page` verbatim for arbitrary strings (fast-check).
- **Component tests** (`shell.test.tsx`, jsdom, `createMemoryHistory`, fresh router + QueryClient per test, `await router.load()` before asserting):
  - AC1 redirect `/` → `/hoje`; each tab renders one `main`, one `h1`, one `nav`.
  - AC2 order and labels from the catalog; `aria-current` on exactly the active link; `userEvent.click` changes `router.state.location.pathname` and `aria-current`.
  - AC3 focus lands on the new `h1` after a click and not on first load; `document.title` per tab.
  - AC4 first Tab focuses the skip link; activating it focuses `#conteudo`.
  - AC5 `/qualquer/rota` renders NotFound without a nav; its link goes to `/hoje`.
  - AC9 `onlineManager.setOnline(false)` shows the banner on a tab and on 404; `true` hides it (reset in `afterEach`).
  - AC10 link and nav class assertions; AC11 `router.routesById['/_app/hoje'].parentRoute.id === '_app'`.
  - axe-core on each tab, 404 and offline shell.
- **States tests** (`states.test.tsx`): build a tiny router with `...routerDefaults` and a test route whose loader throws once then resolves → `ErrorState` (`role="alert"`, the thrown message is absent from `document.body.textContent`) → click retry → content. A never-resolving loader with fake timers past 1000 ms → `LoadingState` with `role="status"`. `EmptyState` renders title, body and action. axe on each.
- **Build check**: AC12 via `smoke-output.ts` on every `pnpm build` (CI included).
- **E2E**: none here; 003 adds Playwright + axe in a real browser (360×640, tab navigation, deep link refresh on `/semana`).

## Out of scope
- 002b: vite-plugin-pwa, manifest, service worker, update prompt, real offline caching (the banner here only reflects connectivity).
- 011b: sign-in/up routes, auth client, `_app` `beforeLoad` guard and `next` handling, sign-out in Eu.
- Real screen content, a top app bar, the `/dev/ui` catalogue, shadcn components, dark-mode toggle, router/query devtools, per-tab scroll memory beyond `scrollRestoration`.

## Risks / notes
- **TanStack Router inline scripts**: its `ScriptOnce`/scroll-restoration script is emitted only during SSR; in this client-only SPA nothing inline is injected. AC12's smoke check plus 003's browser run (CSP violations surface as console errors) catch regressions. If a violation appears, set `scrollRestoration: false` rather than relaxing CSP.
- **React `style` props** are applied via CSSOM, which `style-src 'self'` allows; still prefer Tailwind classes.
- **Deep links on Vercel**: `/semana` already falls back to `index.html` (002 route order); unknown paths return HTTP 200 with the SPA 404 screen, acceptable for a private app.
- **Merge overlap with 002b**: both may touch `main.tsx` (002b registers the SW) and `smoke-output.ts`; keep edits small and additive.
- **jsdom limits**: layout and real 360px fit can't be measured in jsdom; class assertions here, visual check in 003 and a 360px screenshot in the PR.
