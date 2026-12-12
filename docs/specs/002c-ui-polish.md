---
id: 002c
slug: ui-polish
milestone: M0
critical: false        # CSS/layout and shell state components only: no auth/session logic, no DB, no person data, no nutrition math
deps: [002b]
blocked_on: ""
---

# 002c — UI polish pass: rem type scale, nav-aware padding and insets, skeleton delay, sticky offline banner

## Goal
Close four gaps found by the design-rules audit (2026-12-01) in the shared shell, so every screen inherits them instead of each feature fixing them locally. Text sizes should follow the user's text-size setting (DR-10). Content and fixed bars should be positioned from `--prato-nav-h` plus safe-area insets, including landscape, with no magic numbers (DR-7). Fast loads should never flash a skeleton (DR-35). The offline banner should stay visible while the user scrolls without covering focused content (DR-38, DR-43). There is no new copy, feature or dependency.

## Acceptance criteria
- [ ] AC1 rem type scale (DR-10). Given `src/index.css`, Then `--text-xs…3xl` are `0.75 / 0.875 / 1 / 1.125 / 1.375 / 1.75 / 2.125rem`, with line heights unchanged (1.45 body, 1.15 from xl up). `html` no longer sets a px `font-size`. No `src/**/*.tsx` or CSS file has a px font size (`text-[Npx]`, `font-size: Npx`), except the input floor in AC3.
- [ ] AC2 OS text size. Given the built `index.html`, Then it has `<meta name="text-scale" content="scale">`. On Chromium 146+ this makes the root font size follow Android/OS text scaling. The viewport meta still has `viewport-fit=cover` and has no `maximum-scale` or `user-scalable`. `smoke-output.ts` fails the build if either rule breaks. On iOS (WebKit with touch), `html` uses `font: -apple-system-body` inside `@supports (font: -apple-system-body) and (-webkit-touch-callout: none)`, followed by `font-family: var(--font-sans)` and `line-height: 1.45`. This lets the installed PWA follow Dynamic Type. It never applies on desktop Safari.
- [ ] AC3 No iOS focus zoom. Given any `input`, `select` or `textarea`, Then its computed font size is `max(1rem, 16px)`. This is a base-layer rule, so it holds at smaller Dynamic Type settings too.
- [ ] AC4 Single nav offset (DR-7). Given `index.css`, Then `:root` defines `--prato-nav-h: 4rem` (unchanged) and `--prato-nav-offset: calc(var(--prato-nav-h) + env(safe-area-inset-bottom))`. These read it, and none keeps a literal nav height (`4.5rem`, `4rem`, `72px`): `AppLayout` main padding-bottom (`calc(var(--prato-nav-offset) + 0.5rem)`), `SectionStatus` sticky bottom, Semana's sticky action bar, `UpdateBanner` bottom and `html` `scroll-padding-bottom`. A source-scan test enforces this.
- [ ] AC5 Landscape insets (DR-7). Given a landscape phone with side insets, Then the BottomNav pads left and right with `env(safe-area-inset-left/right)`. The horizontal padding of the `main` and header elements in `AppLayout`, `AuthLayout` and `OnboardingLayout` is `max(1rem, env(safe-area-inset-left/right))`. `UpdateBanner`'s horizontal inset and the focused SkipLink's `left` use `max(0.5rem, env(...))`. A unit test checks the classes or styles; e2e checks the layout with the insets at 0.
- [ ] AC6 Content never hidden behind the nav. Given `/eu` and `/receitas/nova` (long enough to scroll) at 360×640 portrait and 640×360 landscape, When the page is scrolled to the bottom, Then the last focusable element in `main` sits fully above the nav's top edge. `document.elementFromPoint` at its centre also returns that element or a descendant. The same holds at 200% root text size (`html { font-size: 200% }` injected), and `scrollWidth ≤ innerWidth` there too (DR-6).
- [ ] AC7 Nav at large text. Given 200% root text at 360px, Then every nav label's `scrollWidth ≤ clientWidth` and no link box overlaps its neighbour. Labels use `font-size: min(0.875rem, 5.5vw)`, so they grow with text size until the cell is full, as native tab bars do. Links stay ≥ 44×44. The accessible names are unchanged.
- [ ] AC8 Skeleton delay (DR-35). Given `routerDefaults`, Then `defaultPendingMs` is `300` and `defaultPendingMinMs` stays `300`. Given a component-level pending state, Then it renders `DelayedLoadingState` (300 ms), never `LoadingState` directly. This covers Recorrentes, Autorizar, LeftoversSection, PortionSection and the Recorrentes `Suspense` fallback. `LoadingState` is used only as a router `pendingComponent` (`routerDefaults`, `AppPending`), which the router already delays. A source-scan test enforces this allowlist.
- [ ] AC9 Persistent loading region. Given `DelayedLoadingState`, When it mounts, Then an empty `role="status"` `aria-live="polite"` region exists at once. If it is still mounted after 300 ms, Then the region holds `t('states.loading')` and the `aria-hidden` skeleton. If it unmounts before 300 ms, Then no skeleton was ever rendered.
- [ ] AC10 Sticky offline banner (DR-38). Given offline (`onlineManager.setOnline(false)` in unit tests, `context.setOffline(true)` in e2e), Then `OfflineBanner`'s persistent region is `sticky top-0 z-30` with `padding-top: env(safe-area-inset-top)`. It sits below dialogs and the SkipLink (z-50) and `UpdateBanner` (z-40). When the page is scrolled to the bottom, Then the banner is fully inside the viewport. At scroll 0 it does not overlap the `h1`. It takes no focus and has no close button, because it reflects connectivity. When back online, Then it disappears and the region stays mounted.
- [ ] AC11 Focus not obscured while offline (DR-43). Given offline and scrolled to the bottom of `/receitas/nova`, When the first form field is focused, Then its top is ≥ the banner's bottom. A rule (`html:has([data-offline-banner]) { scroll-padding-top: calc(env(safe-area-inset-top) + 5rem) }`) does this, and is active only while the banner box is rendered.
- [ ] pt-PT copy: no new strings. The catalog is unchanged and the i18n lint rule stays green.
- [ ] a11y: axe is clean in light and dark on `/hoje` and `/receitas/nova` at 640×360 landscape, and on `/hoje` with the offline banner shown, in both mobile projects. The existing `routes.spec.ts` axe and 360px checks stay green. jsdom axe is clean for `DelayedLoadingState` (empty and filled) and the offline shell.
- [ ] Privacy: N/A. No person data, queries or API changes. The diff contains no `data/` or `.env*` files.
- [ ] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none. **API / MCP**: none. **DB**: none.
- **UI** (all under `apps/app/`):
  - `index.html`: add the `text-scale` meta. `scripts/smoke-output.ts`: assert that meta, `viewport-fit=cover`, and no `maximum-scale`/`user-scalable`.
  - `src/index.css`: rem `--text-*`; `--prato-nav-offset`; `html` font size removed (browser default 100%); the iOS `@supports` block; the `input, select, textarea { font-size: max(1rem, 16px) }` base rule; `scroll-padding-bottom: calc(var(--prato-nav-offset) + 4rem)`; the AC11 `:has()` rule; `.prato-nav-label { font-size: min(0.875rem, 5.5vw) }` in `@layer components`.
  - `src/shell/BottomNav.tsx`: `pl/pr-[env(safe-area-inset-left/right)]`, and label span `prato-nav-label` in place of the link's `text-sm`.
  - `src/shell/AppLayout.tsx`, `AuthLayout.tsx`, `OnboardingLayout.tsx`: inset-aware `px`, and AppLayout bottom padding from `--prato-nav-offset`. `SkipLink.tsx`: inset-aware `focus:left`.
  - `src/context/SectionStatus.tsx`, `src/screens/Semana.tsx`, `src/pwa/UpdateBanner.tsx`: read `--prato-nav-offset`. UpdateBanner also gets inset-aware `left`/`right`.
  - `src/components/states.tsx`: `OfflineBanner` region gets `sticky top-0 z-30 pt-[env(safe-area-inset-top)]`. Its `NoticeBox` gets `data-offline-banner` and inset-aware `px`. `DelayedLoadingState` owns a persistent status region and renders the skeleton body inside it after the delay. `LoadingState` and the delayed variant share one `SkeletonBody` (no new component file).
  - `src/router.tsx`: `defaultPendingMs: 300`; Suspense fallback is `DelayedLoadingState`. Swap 4 call sites: `screens/Recorrentes.tsx`, `screens/Autorizar.tsx`, `me/LeftoversSection.tsx`, `me/PortionSection.tsx`.
  - `docs/design-system.md`: Type scale in rem with the iOS/Android note. `--prato-nav-offset` beside `--prato-nav-h`. The OfflineBanner as sticky (PWA section). The skeleton delay rule: routes use `pendingMs`, components use `DelayedLoadingState`.
- **Files and size**: about 15 source files (~110 lines), tests (~300 lines) and docs (~25 lines), so about 435 changed lines in total. No split.

## Test plan
- **Property tests**: none (no domain logic).
- **Unit/component (Vitest, jsdom)**:
  - `styles/index-css.test.ts`: update the AC10 table to rem values, and check there is no px `font-size` on `html`. New cases for AC2 (the `@supports` block, and `font-family` restored after `font:`), AC3, AC4 (`--prato-nav-offset`), AC11 and `.prato-nav-label`.
  - New `src/styles/layout-rules.test.ts` (source scan over `src/**/*.{tsx,css}`, skipping tests):
    - no `4.5rem` and no literal nav height in a `bottom`/`pb` value;
    - no px font sizes;
    - `<LoadingState` appears only in `states.tsx`, `router.tsx` (`routerDefaults`) and `AppLayout.tsx` (AC4, AC1, AC8).
  - `components/states.test.tsx`:
    - fake timers: `DelayedLoadingState` has an empty status region at 0 ms, the skeleton and text at 300 ms, and an unmount at 299 ms never renders the skeleton (AC9);
    - a route loader resolving at 250 ms never shows `LoadingState`, and one resolving at 2000 ms shows it from 300 ms;
    - replaces the 1000 ms case (AC8);
    - axe on the empty and filled regions.
  - `shell/shell.test.tsx`:
    - offline banner region classes include `sticky top-0` and the `data-offline-banner` box appears only when offline (AC10);
    - BottomNav and main inset classes (AC5);
    - main padding class references `--prato-nav-offset`.
- **Build check**: `smoke-output.ts` AC2 assertions on every `pnpm build`.
- **E2E (Playwright, new `e2e/layout.spec.ts`, A's stored session, skipped on `desktop` and when `EXTERNAL`)**:
  - AC6, for each of `/eu` and `/receitas/nova`, viewports 360×640 and 640×360 (`test.use({ viewport })` per describe):
    - scroll to the bottom;
    - the last focusable element in `main` has `bottom ≤ nav.top`, and `elementFromPoint` hits it;
    - repeated with `page.addStyleTag({ content: 'html{font-size:200%}' })` at 360×640, which also asserts no horizontal scroll and the AC7 label fit, ≥ 44 px links and no overlap.
  - AC10 and AC11 offline (`context.setOffline(true)`, without the console-errors fixture because failed fetches are expected):
    - the banner is visible at scroll 0 below the `h1` (`h1` top ≥ banner bottom);
    - after scrolling to the bottom, its box is within `[0, innerHeight]`;
    - after focusing the first field on `/receitas/nova`, its top is ≥ the banner bottom;
    - after `setOffline(false)`, the banner is gone.
  - a11y: `expectNoAxeViolations` in light and dark at 640×360 on `/hoje` and `/receitas/nova`, and offline on `/hoje`.
- **Manual (PR note)**: on a notched iPhone, installed PWA, portrait and landscape, check the nav and banners clear the home indicator and notch, and that Dynamic Type at a larger size scales the text. Chromium can't emulate non-zero `env(safe-area-inset-*)`, so e2e covers the zero-inset geometry and unit tests cover the env() wiring.

## Out of scope
- Per-screen skeletons shaped like the final layout (the DR-35 first clause). Each feature screen owns its skeleton later. This item only fixes the delay and the shared region.
- Marking connection-dependent actions where they are used (the DR-38 second clause) and the offline write queue (DR-37). These belong to 042/050.
- VisualViewport handling of the keyboard (DR-46), a dark-mode toggle and new tokens.
- Moving `UpdateBanner` on routes without the nav. It keeps its `--prato-nav-h` offset there, as today.

## Risks / notes
- **iOS Dynamic Type**: `-apple-system-body` is 17px at the default "Large" setting, so iOS text is about 6% larger than 16px. This is accepted; layouts are 360px-safe and iPhones are ≥ 375px wide. If Lightning CSS (Tailwind v4) rewrites or drops the keyword, keep the block in a plain `.css` file imported after Tailwind and assert it in the built CSS.
- **`text-scale` meta**: from Chrome 146 the root font size follows Android's font scale. Older browsers ignore it. Don't add `env(preferred-text-scale)` as well, because the two together double-scale.
- **Nav height grows with text** (4rem), so at 200% the nav is about 128px tall. That is correct for DR-6, and `--prato-nav-offset` keeps `main` and the sticky bars in step.
- **Sticky banner** works because `RootLayout` renders a fragment, so the banner's containing block is `#root`, the full page height. A later scroll container on `main` would break it, and the e2e scroll check would catch that.
- `defaultPendingMs` 1000 → 300 changes 002a AC7, as DR-35 intends. The minimum of 300 ms stops a skeleton that has appeared from flickering away.

## Decision record
ADR-097 in `docs/decisions.md`.
