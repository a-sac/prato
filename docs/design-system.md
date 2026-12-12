# Design system — "warm & food-y"

Feels like a friendly cookbook: calm, warm and quick to use with one hand at the supermarket.

## Tokens
| token | light | dark |
|---|---|---|
| `--bg` | #FBF7F0 (cream) | #1C1915 |
| `--surface` | #FFFFFF | #26221D |
| `--surface-2` | #F3EDE2 (oat) | #2F2A24 |
| `--ink` | #2B2620 | #F3EDE2 |
| `--ink-muted` | #6B6157 | #B5AA9C |
| `--primary` (herb) | #4F7A52 | #8DB98F |
| `--accent` (tomato) | #D9583B | #F08A6E |
| `--butter` | #F2C14E | #E8C36A |
| `--line` | #E6DCCB | #3A342C |
| `--success` | #4F7A52 | #8DB98F |
| `--warning` | #8F5F00 | #E8B04B |
| `--field-border` | #857A6D | #857A6D |
| `--danger` | #B42318 | #F97066 |
| `--info` | #1D5FA8 | #7DB3EC |
| `--danger-soft` | #FEF3F2 | #3A1F1C |
| `--warning-soft` | #FFF4D6 | #38301A |
| `--success-soft` | #F0F7F0 | #1F2F21 |
| `--info-soft` | #E8F1FB | #1B2A3C |

Rule: tomato is for emphasis and new items, **never** for "bad food".

Implementation: tokens are CSS variables named `--prato-<token>` in `apps/app/src/styles/tokens.css` (tomato is `--prato-tomato`; shadcn `--accent` maps to surface-2). `--prato-on-primary` (#FFFFFF light, #1C1915 dark) is the text colour on primary. Contrast notes: herb text is not used on oat, and tomato is not used as small text in light mode. `tokens.test.ts` checks AA contrast in both themes.

## Feedback states
Four tones carry the meaning of a system message; each has a foreground (`--prato-<tone>`) and a soft tint (`--prato-<tone>-soft`). `tokens.test.ts` checks that ink, ink-muted and the tone colour itself reach AA (4.5:1) on the tint and on bg/surface, in both themes.

| tone | use for | live-region role |
|---|---|---|
| danger | form and system errors (wrong credentials, rate limit, failed request, route error) | `alert` |
| warning | degraded but working state (offline) | `status` |
| success | an action completed | `status` |
| info | neutral news (update available) | `status` |

Rules:
- **Never colour alone.** Every notice has an icon (lucide, `aria-hidden`), text and a 4px left border in the tone colour. Fields in error also get a 2px danger border, an icon and the message linked by `aria-describedby`.
- **Never for food.** Danger, warning and the other tones are for system and form feedback only, never to judge food, a meal or a diet (docs/safety.md). Tomato stays emphasis-only.
- Live regions are persistent: the region is always mounted and only its content changes, so screen readers announce it.

Components (`apps/app/src/components/notice.tsx`): `Notice` (persistent region with the right role plus the box; empty when it has no children) and `NoticeBox` (the box alone, for use inside an existing live region such as OfflineBanner, ErrorState and UpdateBanner). Field errors in `TextField` and `PasswordField` use the danger text colour with a small icon.

## Type
Fraunces (headings, 600) + Figtree (UI). Scale: 12 / 14 / 16 (body) / 18 / 22 / 28 / 34. Line height 1.45 body, 1.15 headings.

## Space, shape, motion
- 8-pt grid (4, 8, 12, 16, 24, 32)
- radius 16 (cards) / 12 (inputs) / 999 (chips)
- soft shadow `0 1px 2px rgb(43 38 32 / .06), 0 4px 16px rgb(43 38 32 / .06)`
- motion 150–200 ms ease-out; respects `prefers-reduced-motion`

## Accessibility
WCAG AA contrast, tap targets ≥ 44px, visible focus rings (herb), works at 360px width, every icon labelled.

## Components
MealCard, SlotRow, PortionChip, AttendanceChip, ComplianceRing (owner only), ScoreBadge (neutral wording, optional), GroceryItemRow, AisleSection, StoreTotalCard, BudgetBar, DailyCard, TrendChart, DiffView, Sheet, BottomNav, EmptyState, OfflineBanner, Notice.

A living catalogue lives at the `/dev/ui` route (dev builds only). A first HTML mock is linked in `docs/screens.md` once approved.

## PWA
- **Icon mark**: a cream plate on a herb background (`apps/app/public/favicon.svg`, paths only). PNG/ICO variants are generated once with `pnpm --filter @prato/app icons` and committed; the maskable and Apple icons use the light `--prato-bg` background and keep content inside the safe zone.
- **UpdateBanner**: non-modal, inside a persistent `role="status"` region, fixed above the bottom nav at `bottom: calc(var(--prato-nav-offset, 0px) + 0.5rem)`, with side insets `max(0.5rem, env(safe-area-inset-left/right))`. Two ≥ 44px buttons ("Atualizar", "Agora não"); it never takes focus.
- **`--prato-nav-h`**: CSS variable for the BottomNav height, set to `4rem` on `:root` in `apps/app/src/index.css`; BottomNav's inner row consumes it as its height (`h-[var(--prato-nav-h)]`), so it is the single source; the banner sits above it.
- **`--prato-nav-offset`**: `calc(var(--prato-nav-h) + env(safe-area-inset-bottom))`, beside `--prato-nav-h`. `main` padding-bottom, SectionStatus, Semana's action bar, UpdateBanner and `scroll-padding-bottom` read it; no literal nav height anywhere (enforced by a source scan).
- **OfflineBanner**: its persistent region is `sticky top-0 z-30` with `padding-top: env(safe-area-inset-top)`, below dialogs, SkipLink (z-50) and UpdateBanner (z-40). It takes no focus. While the banner box (`data-offline-banner`) renders, `html` gets a `scroll-padding-top` so a focused field is not left under it (DR-43).
- **Type scale**: rem (`0.75 / 0.875 / 1 / 1.125 / 1.375 / 1.75 / 2.125`), so text follows the user's setting. Android/Chromium follows via `<meta name="text-scale" content="scale">`; iOS installed PWAs via `font: -apple-system-body` (touch WebKit only). Inputs stay at `max(1rem, 16px)` to avoid iOS focus zoom. Nav labels use `min(0.875rem, 5.5vw)`.
- **Skeleton delay**: routes use the router's `defaultPendingMs` (300 ms); components use `DelayedLoadingState` (persistent empty status region, skeleton after 300 ms), never `LoadingState` directly.

## Design rules (checklist)

Implementers and reviewers check every UI change against these rules. Each rule is one checkable statement; the tag in brackets points to the source list at the end. "DR-n" is the stable id to cite in reviews. Feedback tones (`danger`, `warning`, `success`, `info`) and the Notice component come from the separate feedback-states change; these rules only say how to use them.

### Principles
- **DR-1** Give every screen one obvious primary action; a new flow must remove a decision or a step, and its spec says which. [PRD §0] [NN/g-mobile]
- **DR-2** Prefill the most likely choice (last store, household context, usual portion) so the common path is "accept and go", and never ask again for what the app already knows or the user already entered. [PRD §0] [NN/g-forms] [WCAG 3.3.7]
- **DR-3** Keep each unexpected event (eating out, someone away, leftovers, a changed workout) reachable in ≤ 2 taps from Hoje. [PRD §0]

### Layout & touch
- **DR-4** Make every tap target ≥ 44 × 44 CSS px (`min-h-11 min-w-11`), with ≥ 8 px between adjacent targets. [HIG-a11y] [WCAG 2.5.8] [NN/g-touch]
- **DR-5** Place primary and frequent actions in the lower half of the screen, within thumb reach; nothing routine lives only in a top corner. [HIG-layout] [NN/g-touch]
- **DR-6** Lay out from 360 px wide with no horizontal page scroll, and keep content and function at 200 % text size. [WCAG 1.4.10] [WCAG 1.4.4]
- **DR-7** Pad fixed bars with `env(safe-area-inset-*)` (bottom, plus left/right in landscape) and position against `--prato-nav-h`, never a duplicated magic number. [HIG-layout] [MDN-env]
- **DR-8** Give every gesture (swipe, drag to reorder, long-press) a visible single-tap alternative, and never hide information or actions behind hover. [WCAG 2.5.1] [WCAG 2.5.7] [MDN-hover]

### Typography & content
- **DR-9** Use the type scale only; body text is 16 px, 14 px is for secondary metadata, 12 px only for badges, and nothing smaller. [HIG-type]
- **DR-10** Express type sizes in `rem` so they follow the user's text-size setting; use ≥ 16 px text in inputs so iOS Safari does not zoom on focus, and never disable pinch-zoom (`user-scalable=no`, `maximum-scale`). [WCAG 1.4.4] [HIG-type]
- **DR-11** Front-load the key fact (dish, quantity, time, price); never truncate numbers, quantities or units. [NN/g-mobile]
- **DR-12** Format numbers, money, dates and units with `Intl` for `pt-PT` (1,5 kg · 12,40 € · 24-hour time) and always show the unit. [MDN-Intl]

### Colour & contrast
- **DR-13** Keep text contrast ≥ 4.5:1 (≥ 3:1 for ≥ 24 px, or ≥ 18.66 px bold) in both themes, and add every new token pair to `tokens.test.ts`. [WCAG 1.4.3]
- **DR-14** Keep icons, input borders, checkboxes, focus rings and chart marks ≥ 3:1 against adjacent colours. [WCAG 1.4.11]
- **DR-15** Never let colour alone carry meaning: status, selection, active tab, errors and plan fit also use text, an icon or shape. [WCAG 1.4.1]
- **DR-16** Use colours only through tokens, and check every screen in light and dark before merging. [HIG-dark]
- **DR-17** Keep tomato for emphasis and "new"; it is never a food judgement and never stands in for the danger tone. [Safety 6]

### Feedback states
- **DR-18** Show feedback only through the four tones (`danger`, `warning`, `success`, `info`) and the Notice component, always as colour + icon + text. [WCAG 1.4.1] [NN/g-errors]
- **DR-19** Make errors look like errors: danger tone, icon, and a specific message next to its source, never muted plain text. [NN/g-errors] [WCAG 3.3.1]
- **DR-20** Match weight to severity: inline for a field, a banner for a screen, a dialog only when the user must decide before continuing. [NN/g-errors] [M3-snackbar]
- **DR-21** Announce status changes (saved, added, offline, synced) through a persistent `role="status"` region without moving focus; use `role="alert"` only for errors. [WCAG 4.1.3]
- **DR-22** Acknowledge every tap within 0.1 s (pressed state or optimistic update); show progress after 1 s, and after 10 s let the user carry on elsewhere; pressed, focused, selected and disabled states look distinct, and an unavailable action says why. [NN/g-response] [M3-states]

### Forms & errors
- **DR-23** Give every input a visible label (a placeholder is not a label) and keep hints visible while typing. [WCAG 3.3.2] [NN/g-forms]
- **DR-24** Validate on submit or blur, not on every keystroke; on submit, move focus to the first field in error. [NN/g-errors] [NN/g-forms]
- **DR-25** Say what happened and how to fix it in neutral words; no codes, no blame. [WCAG 3.3.3] [NN/g-errors]
- **DR-26** Never clear what the user typed after an error, a network failure or going offline. [NN/g-errors]
- **DR-27** Set `type`, `inputmode` and `autocomplete` on every field (decimal for quantities, `email`, `current-password`, `new-password`). [WCAG 1.3.5] [MDN-inputmode]
- **DR-28** Allow paste and password managers in sign-in and never use a cognitive test (puzzles, transcription). [WCAG 3.3.8]

### Navigation & flows
- **DR-29** Keep the bottom nav to the four tabs, each with icon + text label; returning to a tab restores its scroll and state. [HIG-tabbars]
- **DR-30** Prefer undo to confirmation: reversible actions (check off, remove item, swap, skip) happen at once and offer "Desfazer" for ≥ 5 s, and the snackbar does not dismiss while focused. [NN/g-confirm] [M3-snackbar]
- **DR-31** Confirm only destructive actions that cannot be undone; label buttons with the outcome ("Apagar lista" / "Manter"), never "Sim/Não", and never focus the destructive one by default. [NN/g-confirm] [HIG-alerts]
- **DR-32** Use sheets for short, contextual tasks (swap, quick-add) with a visible close button; multi-step tasks get a full screen. [HIG-sheets]
- **DR-33** Give every screen a URL and an in-app way back; no dead ends, and error and 404 screens offer a next step. [web.dev-design]
- **DR-34** After navigation, move focus to the screen's `h1` and update `document.title`. [WCAG 2.4.3]

### Loading, empty & offline
- **DR-35** Use a skeleton shaped like the final layout for screen loads, and delay it ~300 ms so fast responses don't flash. [NN/g-skeleton] [NN/g-response]
- **DR-36** Make every empty state say what will appear here and offer the one action that fills it. [NN/g-empty]
- **DR-37** Keep today's meals, the shopping list and the open recipe readable and checkable offline; queue changes and show a visible "por sincronizar" state. [web.dev-offline]
- **DR-38** Keep the offline banner visible while offline without blocking, and mark actions that need a connection where they are used. [NN/g-errors]

### Motion & haptics
- **DR-39** Use motion (150–200 ms, ease-out) only to show cause and effect; motion never carries information alone. [M3-motion]
- **DR-40** Under `prefers-reduced-motion`, replace movement with a fade or nothing; no parallax or autoplay. [WCAG 2.3.3] [MDN-prm]
- **DR-41** Treat haptics as a bonus, never the only feedback: use native `<input type="checkbox" switch>` for on/off settings (iOS adds a haptic), and don't depend on the Vibration API or hidden-switch tricks. [HIG-haptics] [WebKit-switch]

### Accessibility
- **DR-42** Build controls from native elements (`button`, `a`, `input`) or the full ARIA pattern, operable by keyboard and VoiceOver in a logical order; run axe in both themes on every touched screen and VoiceOver-test new flows. [WCAG 2.1.1] [APG]
- **DR-43** Keep the herb focus ring visible and never hidden under the bottom nav, banners or sticky headers (use `scroll-padding`). [WCAG 2.4.11]
- **DR-44** Label every icon-only control from the catalogue and mark decorative icons `aria-hidden`. [WCAG 1.1.1]

### iOS PWA specifics
- **DR-45** Design for standalone mode: no reliance on the browser's back button or URL bar, and `theme-color` set per colour scheme. [web.dev-design]
- **DR-46** Size full-height layouts with `dvh`/`svh`, not `100vh`, and keep fixed bottom UI clear of the on-screen keyboard (VisualViewport) or hide it while typing. [MDN-VisualViewport]
- **DR-47** Contain scroll chaining with `overscroll-behavior` on inner scrollers, and offer an in-app refresh wherever data can go stale. [MDN-overscroll]

### Kitchen & shopping contexts
- **DR-48** Make cook mode messy-hands friendly: one step at a time, step text ≥ 20 px, next/previous targets ≥ 56 px, and timers show an end time ("pronto às 19:42") because they stop in the background. [HIG-a11y] [NN/g-touch] [MDN-visibility]
- **DR-49** Keep the screen awake in cook mode with the Screen Wake Lock API; re-request it on `visibilitychange`, feature-detect it, and fail silently (home-screen apps support it from iOS 18.4). [MDN-wakelock] [Safari-18.4]
- **DR-50** Make the whole shopping row the check-off target; checked items move to a "no carrinho" group with a tick and strikethrough (not colour alone) and uncheck with one tap. [WCAG 1.4.1] [NN/g-touch]
- **DR-51** Keep shopping and cooking completable one-handed, with no typing on the routine path; quantity and unit are bold and readable at arm's length. [HIG-layout] [NN/g-mobile]

### Microcopy (pt-PT)
- **DR-52** Put every string in `pt-PT.ts`, using European Portuguese spelling (AO90) and vocabulary: ecrã, palavra-passe, telemóvel, frigorífico, "A guardar…" (never tela, senha, celular, geladeira or "Salvando"). [AMA]
- **DR-53** Address the user as "tu" everywhere ("Tenta outra vez"), never mixing in "você" or impersonal forms. [AMA]
- **DR-54** Write sentence case, one idea per sentence, and buttons as verbs naming the outcome ("Adicionar à lista", "Guardar"), never "OK". [HIG-writing] [AMA]

### Privacy in the UI
- **DR-55** Show diet, health, measurement, supplement and compliance data only to its owner unless they shared that category (off by default); sharing switches live only in Eu → Casa and say plainly what the other person will see; shared data is labelled with whose it is and read-only. [ADR-033] [ADR-034] [Safety 10]
- **DR-56** Never leak private data through side channels: notifications, counts, badges, empty states, disabled states or error messages use neutral wording that reveals nothing about the other member. [ADR-033] [Safety 10]

### Safety in the UI
- **DR-57** Describe food and plan fit neutrally ("abaixo do plano"); never use the danger tone, red or shaming words for food choices. [Safety 6]
- **DR-58** Show every estimate (nutrition, price, OCR, targets) as a range or with its confidence and source, e.g. "≈ 12–15 €" or "estimativa · rever com a nutricionista". [Safety 3b] [Safety 5]
- **DR-59** Keep scores, compliance and streaks optional and hideable, and leave them out of the partner's default view. [Safety 7] [Safety 8]
- **DR-60** Label adaptations as proposals with an explicit review step, and never phrase copy as diagnosis or prescription. [Safety 1] [Safety 2]

### Sources
- **PRD §0**: `docs/PRD.md`, North star. **Safety n**: `docs/safety.md`, rule n. **ADR-033 / ADR-034**: `docs/decisions.md`.
- **WCAG x.y.z**: W3C, Web Content Accessibility Guidelines 2.2, success criterion x.y.z — https://www.w3.org/TR/WCAG22/
- **APG**: W3C, ARIA Authoring Practices Guide — https://www.w3.org/WAI/ARIA/apg/
- **HIG-a11y**: Apple HIG, Accessibility (44 × 44 pt minimum hit target) — https://developer.apple.com/design/human-interface-guidelines/accessibility
- **HIG-layout**: Apple HIG, Layout (safe areas) — https://developer.apple.com/design/human-interface-guidelines/layout
- **HIG-type**: Apple HIG, Typography (Dynamic Type, minimum sizes) — https://developer.apple.com/design/human-interface-guidelines/typography
- **HIG-dark**: Apple HIG, Dark Mode — https://developer.apple.com/design/human-interface-guidelines/dark-mode
- **HIG-tabbars**: Apple HIG, Tab bars — https://developer.apple.com/design/human-interface-guidelines/tab-bars
- **HIG-sheets**: Apple HIG, Sheets — https://developer.apple.com/design/human-interface-guidelines/sheets
- **HIG-alerts**: Apple HIG, Alerts (destructive buttons) — https://developer.apple.com/design/human-interface-guidelines/alerts
- **HIG-haptics**: Apple HIG, Playing haptics — https://developer.apple.com/design/human-interface-guidelines/playing-haptics
- **HIG-writing**: Apple HIG, Writing — https://developer.apple.com/design/human-interface-guidelines/writing
- **M3-states**: Material Design 3, Interaction states — https://m3.material.io/foundations/interaction/states/overview
- **M3-snackbar**: Material Design 3, Snackbar guidelines — https://m3.material.io/components/snackbar/guidelines
- **M3-motion**: Material Design 3, Motion — https://m3.material.io/styles/motion/overview
- **NN/g-errors**: NN/g, Error-Message Guidelines — https://www.nngroup.com/articles/error-message-guidelines/
- **NN/g-confirm**: NN/g, Confirmation Dialogs Can Prevent User Errors (If Not Overused) — https://www.nngroup.com/articles/confirmation-dialog/
- **NN/g-forms**: NN/g, Website Forms Usability — https://www.nngroup.com/articles/web-form-design/
- **NN/g-empty**: NN/g, Designing Empty States in Complex Applications — https://www.nngroup.com/articles/empty-state-interface-design/
- **NN/g-skeleton**: NN/g, Skeleton Screens 101 — https://www.nngroup.com/articles/skeleton-screens/
- **NN/g-response**: NN/g, Response Times: The 3 Important Limits — https://www.nngroup.com/articles/response-times-3-important-limits/
- **NN/g-touch**: NN/g, Touch Targets on Touchscreens — https://www.nngroup.com/articles/touch-target-size/
- **NN/g-mobile**: NN/g, Mobile UX topic — https://www.nngroup.com/topic/mobile-and-tablet-design/
- **web.dev-design**: web.dev, Learn PWA: App design — https://web.dev/learn/pwa/app-design
- **web.dev-offline**: web.dev, Learn PWA: Offline data — https://web.dev/learn/pwa/offline-data
- **MDN-env**: MDN, `env()` and safe-area insets — https://developer.mozilla.org/en-US/docs/Web/CSS/env
- **MDN-hover**: MDN, `@media (hover)` — https://developer.mozilla.org/en-US/docs/Web/CSS/@media/hover
- **MDN-prm**: MDN, `prefers-reduced-motion` — https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion
- **MDN-overscroll**: MDN, `overscroll-behavior` — https://developer.mozilla.org/en-US/docs/Web/CSS/overscroll-behavior
- **MDN-VisualViewport**: MDN, VisualViewport API — https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport
- **MDN-inputmode**: MDN, `inputmode` — https://developer.mozilla.org/en-US/docs/Web/HTML/Global_attributes/inputmode
- **MDN-Intl**: MDN, `Intl.NumberFormat` — https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/NumberFormat
- **MDN-wakelock**: MDN, Screen Wake Lock API — https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API
- **MDN-visibility**: MDN, Page Visibility API — https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API
- **Safari-18.4**: Apple, Safari 18.4 release notes ("Fixed Wake Lock API for Home Screen Web Apps") — https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes
- **WebKit-switch**: WebKit blog, An HTML Switch Control (iOS haptic on toggle) — https://webkit.org/blog/15054/an-html-switch-control/
- **AMA**: Agência para a Modernização Administrativa (LabX), linguagem clara guidance — https://www.ama.gov.pt/documents/24077/228618/ama_manual_OS_labx20200922.pdf/e9cdd88a-4061-4b8f-be74-027ad596c87c
