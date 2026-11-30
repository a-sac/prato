# Prato — Product Requirements

> Public document. Describes the product generically ("the owner", "the partner"). Personal details (the actual dietitian plan, health data, names) live only in the private `data/` folder.

## 0. North star (owner, 2026-11-30)
Make **cooking and grocery shopping as easy as possible**, and help the household make the **best decision at every moment**. That covers planning the week, the daily adaptations, and unexpected events (eating out, a changed workout, leftovers, someone away). Over time, Prato uses what it learns from the daily log and other data to help each person **reach their goals**, always within their dietitian's plan.

**Priorities, in order:**
1. **Primary job:** meals, nutrition and groceries (planning, cooking, shopping, adapting, logging), for the whole household.
2. **Secondary job:** each person's health and workout goals (estimates, plan fit, training-aware meals, later performance insights).

The secondary job builds on the primary one and never complicates it.

Every spec is checked against this:
- **Effort:** does it remove a decision or a step?
- **Real life:** does it handle the unexpected?
- **Goals:** does it move a person closer to their goals, safely and transparently?

## 1. Problem
The owner follows a dietitian's meal plan (portion/exchange lists, example menus, rules), updated after each appointment. They live with a partner and share lunch and dinner. Following the plan *realistically* is hard:
- Weekly planning from scratch takes effort, and generic planners suggest food they never cook.
- Shared meals must suit two people with different needs, without cooking twice.
- Shopping across several supermarkets (one big weekly shop plus nearby top-ups and promotions) with no cost visibility.
- No support between appointments: Am I eating enough on training days? What should I eat before a workout? What should I order when eating out?
- Learning what works (e.g. a snack that fits the plan and is enjoyed) is lost week to week.

## 2. Users
- **Owner**: has a NutritionProfile (dietitian plan), athlete goals (CrossFit, running, occasional team sports), Apple Watch, Claude subscription (Max now, Pro later).
- **Partner**: shares main meals, wants the shared week, portions, recipes and shopping list; no diet content by default; Claude Free plan. May add her own goals later.

## 3. Principles
1. **Repertoire-first**: ~70–80% of a week is dishes the household already cooks; 1–3 new recipes per week, with steps.
2. **The dietitian plan is the authority.** Prato proposes and explains; it never silently changes the plan.
3. **Two people, one kitchen**: one base dish, personal portions/components, private personal data.
4. **App-first, token-frugal**: every routine flow works in-app with zero Claude usage; Claude (MCP) is for things that need a brain. Must fit Claude Pro (owner) and Free (partner).
5. **Learn from reality**: logs → habits → anchors → better next weeks.
6. **Calm, warm, non-judgemental** (see `safety.md`).

## 4. Scope by release
### v1 (M0–M6)
- **Accounts & household**: 2 allowlisted accounts, invite, roles, private personal data, install-to-home-screen PWA.
- **Claude connector**: remote MCP with OAuth for both accounts; ~9 lean tools; guided prompts.
- **Plan rules**: import from PDF or multiple images via Claude → draft → diff review → activate; versioned, editable in the app and via Claude; supplements tracked (prescribed vs not).
- **Targets without screenshots**: the plan's documents may list portions but no macro targets. Prato (a) **derives** per-meal and daily macros from the prescribed foods and portions using food composition data, and (b) optionally **estimates** daily targets from measurements, goal and training load (standard equations). Every target is labelled with its source (`dietitian` / `derived` / `estimated`). Estimates are proposals for the dietitian to review and never override prescribed portions.
- **Measurements (owner)**: weight, body fat, waist and trend; entered in the app or via Claude; private.
- **Recipes**: household repertoire + curated recipe bank (~150 PT recipes, steps, Bimby variant, exchange mapping).
- **Household context**: attendance per meal (home / out / lunch box / guests), busy days, who cooks + time, equipment, modes (holidays, sick, free meal).
- **Weekly planner**: deterministic domain planner + Claude patches; shared vs personal meals; per-person portions/components; batch cooking & leftovers; busy-day quick meals; compliance for profiles that have rules.
- **Flexible day-to-day (ADR-009)**: every meal has an "Ajustar" sheet: something else tonight, swap with another meal (e.g. tomorrow's lunch), move, quick meal, eaten out, all instant and zero-token with compliance + shopping diff and undo. Context changes (attendance, busy day, guests, later training time) produce suggested fixes to accept or ignore. Anything free-form ("mudei o crossfit para as 7h, o que ajusto?") goes to the user's Claude via MCP, with a "Pedir ao Claude" hand-off button.
- **Shopping**: single list for food + non-food; aisles; staples at home; recurring items; quick-add; live shared check-off (polling), offline.
- **Logging & learning**: one-tap log (as planned / swapped / skipped / eaten out), chat logging, habit stats, anchors, weekly retro, prep reminders (web push).
- **Prices**: stores (Mercadona, Continente, Lidl, Aldi, Auchan, Pingo Doce), price points from receipts (digital PDF → on-device OCR → Claude fallback), rationed web lookup via Claude, promotions, per-store estimate with confidence, cheapest + split suggestion, weekly budget; "Claude usage" card.

### v1.5 — Companion
Athlete module (default schedule + overrides, sessions via Claude or Apple Watch through an iOS Shortcut, pre/post fuel suggestions, training- vs rest-day adequacy, measurements trend), dietitian report (templated), pantry + purchase predictions ("costumas comprar", "da última vez", "está a acabar"), daily tip/quiz/ingredient-guess game from a sourced content bank.

### v2
Partner profile with own goals and two-profile shared-meal optimisation; Snap & decide (plate photo score via Claude, product barcode check via Open Food Facts in-app, menu/delivery helper via Claude); recipe import from links; optional in-app Claude API; store price fetchers (only where ToS allows).

### Non-goals (for now)
Native apps, public sign-up, multi-household SaaS, calorie-counting-first UX, paid features.

## 5. v1 acceptance scenarios
1. Both members sign in and connect Prato in their own Claude app. The partner never sees the owner's health data, including through MCP.
2. The owner shares the plan PDF/images in Claude → reviews the diff in the app → activates it. Editing one slot creates a new version and flags meals that no longer fit.
3. "Gerar semana": ≥ 70% known dishes, 1–3 new recipes with steps, shared dinners with different portions, lunch boxes on lunch-box days, compliance shown to the owner only.
4. "quinta não jantamos em casa, e adapta sexta para algo rápido" via Claude updates the plan and the shopping list (diff).
5. The list contains meal items + detergent + recurring milk; the partner checks items off and the owner sees it within ~5 s; it works offline.
6. After an in-app receipt scan (no Claude) and one "atualiza preços" chat, the list shows Mercadona/Continente/Lidl totals with confidence and a suggested split.
7. "Hoje não me apetece isto" on tonight's dinner shows 3 alternatives in the app (no Claude); picking one, or swapping it with tomorrow's lunch, updates the week and the list with a diff and can be undone.
8. Logging the same snack yogurt for 2 weeks makes it an anchor in the next generated week.
9. Token frugality: "Gerar semana" uses no Claude; a "planear semana" chat finishes in ≤ 6 turns; the CI token-budget test is green; the partner completes a week with zero Claude usage.

## 6. Reference product
PlanMyMeals (PT): we match per-store basket price compare and batch cooking/leftovers. We differ on repertoire-first plans, real dietitian-plan nutrition, chat, no paywall, athlete support and two-person optimisation.

## 7. Domain model
See `docs/domain-model.md`.

## 8. Constraints
Free tiers (Vercel Hobby, Neon free); public repo; pt-PT; must keep working if Claude is unavailable.
