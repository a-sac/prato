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
- **UpdateBanner**: non-modal, inside a persistent `role="status"` region, fixed above the bottom nav at `bottom: calc(env(safe-area-inset-bottom) + var(--prato-nav-h, 0px) + 8px)`. Two ≥ 44px buttons ("Atualizar", "Agora não"); it never takes focus.
- **`--prato-nav-h`**: CSS variable for the BottomNav height, set to `4rem` on `:root` in `apps/app/src/index.css`; BottomNav's inner row consumes it as its height (`h-[var(--prato-nav-h)]`), so it is the single source; the banner sits above it.
