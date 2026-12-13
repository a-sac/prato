---
id: 025c
slug: plan-fit-check
milestone: M2
critical: true         # nutrition math that drives a recommendation (dietitian review), plan authority (safety 2, 3, 3b), per-person diet data
deps: [025b]           # 020 PlanRules + 025b estimated ranges; 051 logged patterns optional (dormant until it lands)
blocked_on: ""
---

# 025c — Plan-fit check: divergence signals, hysteresis and dietitian summary (domain)

The full item (domain, storage, API, MCP field, card, summary screen) is about 1,300 changed lines, so it is split into three. **025c** (this spec) is pure domain: observations, signals with hysteresis, mute logic and the summary model. **025d** (critical) adds the person-scoped table, the API and the `context` digest field. **025e** (not critical) adds the pt-PT card, the summary screen and sharing. Their designs are settled below. The split goes into `docs/backlog.md`; if the parallel 025a/025b planners already used 025d/025e, renumber.

## Goal
ADR-022: when the active plan no longer fits (for example, the current training load needs more energy than the plan gives), Prato suggests reviewing it with the dietitian and offers a short summary to share. It never edits PlanRules, never proposes a number to eat and never prescribes (safety 1–3b). One pure, conservative decision makes the app and Claude say the same thing, and hysteresis stops the card from flapping.

## Acceptance criteria
Assumptions: 020's `PlanRulesContent`, `Target`, `DayType`, `SlotKind` and `dailyTargetsFor` exist. 025b produces per-day-type estimated ranges for kcal and protein plus method metadata. The server maps them into the structural `EstimateInput` below, so renames in 025b don't touch this module. 039 later supplies week-specific training load (`source: 'week'`). 051 supplies weekly slot counts; until then `logged = []`.

- [ ] AC1 Observe. `observe({ at, plan: { version, effectiveFrom, content }, estimate, training })` returns an `Observation`.
  - Plan values per day type are the midpoint of `dailyTargetsFor(content, dt).kcal / .proteinG`, but only when that target's `source` is `dietitian` or `derived`. An `estimated` or missing target gives `null`, so an estimate is never compared with itself.
  - (Amended in review, stricter.) A `derived` target counts only when `plan.derivedComplete[block][macro] === true` (025a `partial: false`; `block` is the stored daily block, so training falls back to rest). Otherwise it is not comparable: `null`, with source `derivedPartial`, because a partial derived target undercounts the plan.
  - `estimate: null | { training, rest: { kcal: [lo, hi], proteinG: [lo, hi] }, method: { energy: 'mifflinStJeor', activityFactor, proteinGPerKg: [lo, hi] } }`.
  - `training: { daysPerWeek (integer 0–7), minutesPerWeek (0–2100), source: 'routine' | 'week' }`.
  - Values are rounded (kcal to 10, protein to 1 g, minutes to 15), so jitter does not create new observations.
- [ ] AC2 Gap. `energyGap(obs) = 1 − planWeek / estLoWeek`, where `planWeek = (d·plan.training + (7−d)·plan.rest) / 7`, `estLoWeek` is the same mix of each day type's **lower** bound, and `d = daysPerWeek`. `proteinGap` works the same way. Either is `null` when an input is missing. A positive gap means the plan sits below the bottom of the estimate.
- [ ] AC3 Timeline. `appendObservation(timeline, obs)` appends only when `obs` differs from the last entry (ignoring `at`), so appending the same value twice equals appending it once. `at` must be strictly increasing, otherwise `outOfOrder`. It keeps the newest entry older than 182 days as an anchor, drops the older ones, and caps the list at 52 entries.
- [ ] AC4 Energy/protein hysteresis. `evaluatePlanFit({ timeline, logged, today })` replays the timeline day by day: each observation holds until the next one, and the last holds through `today`. Separately for `energyBelowEstimate` and `proteinBelowEstimate`, each day is classed as `above` (gap ≥ 0.10), `clear` (gap < 0.05), `band` (in between) or `unknown` (gap `null`).
  - Off → raised on the 21st consecutive `above` day under the same plan version. `since` = that day.
  - Raised → off on the 14th consecutive `clear` day.
  - `band` keeps the current state and resets both runs.
  - A plan version change or an `unknown` day sets the kind off and resets both runs: a new plan gets its own 21 days, and there is no claim without data.
- [ ] AC5 Logged hysteresis (051). The input is `logged: { weekStart, slot, logged, skipped }[]` for complete weeks only.
  - A week counts only when `logged ≥ 4`. Otherwise it, or a missing week, is `unknown`: both runs reset and the state stays.
  - (Amended in review, stricter.) A week counts only when all seven days are under one observed plan version (lazy observations: each holds until the next). A week that starts before the first observation, or with a plan change inside it, is not counted; a change still resets.
  - `slotOftenSkipped` (per slot in the active plan) raises after 3 consecutive counted weeks with `skipped / logged ≥ 0.6` and clears after 2 consecutive weeks below 0.4.
  - Only `skipped` counts; swapped and eaten-out meals do not. A plan version change resets it.
- [ ] AC6 One direction (safety 3). No signal exists for a plan *above* the estimate, and nothing can nudge toward eating less. For any input where each day type's plan value is ≥ its estimated lower bound, the energy and protein kinds are never raised.
- [ ] AC7 Mute.
  - `planFitView(status, prefs, today)` returns `{ visible, kinds, since, muted: null | 'disabled' | 'snoozed' | 'reviewed' }`. `prefs = { enabled, ack: null | { kind: 'snooze', until } | { kind: 'reviewed', planVersion, kinds } }`.
  - `snoozed` applies while `today < until`.
  - `reviewed` applies while the plan version is unchanged and the raised kinds are a subset of the acknowledged ones.
  - `applyPlanFitAction(prefs, action, { today, status })` handles:
    - `snooze`: `until = today + 28`;
    - `reviewed`: records the current version and kinds;
    - `enable` / `disable`: flips `enabled` and keeps `ack`.

    `reviewed` with nothing raised returns `nothingToAck` and leaves `prefs` unchanged.
- [ ] AC8 Summary. `planFitSummary({ status, timeline, logged, today })` returns `PlanFitSummary`:
  - `{ v: 1, asOf, plan: { version, effectiveFrom, sources: { kcal, proteinG } } }`;
  - `dayTypes.{training,rest}: { planKcal, estKcal: [lo, hi], planProteinG, estProteinG: [lo, hi] }`;
  - `method` (from the estimate);
  - `training: { daysPerWeek, minutesPerWeek, source }`;
  - `trend`: at most 6 weekly points `{ weekStart, trainingDays, trainingMin, energyGapPct, proteinGapPct }`;
  - `signals: [{ kind, since, gapPct } | { kind: 'slotOftenSkipped', slot, skippedPct, weeks }]`;
  - `questions: QuestionCode[]` (`trainingLoadAccounted`, `energyForTraining`, `proteinRange`, `slotTiming`), one per raised kind, plus `trainingLoadAccounted` whenever an energy signal is raised;
  - `uncertainty: { energyPct: 10 }`.

  Percentages are floored to multiples of 5, so they never overstate. Every kcal and protein number in the summary is a plan value or an estimate bound taken from the inputs: the domain never computes or proposes a target. The summary has no ids, names, foods, free text or individual logs, and no body-weight field; it is still measurement-grade data, because `estProteinG` gives the weight back (alone, through the public g/kg bands, or ÷ `method.proteinGPerKg`), so the summary is `self`-only (ADR-099).
- [ ] AC9 Validation and purity. `validatePlanFitDoc(doc)` covers `{ v: 1, timeline, prefs }` against `PLAN_FIT_BOUNDS`, with ADR-017 issue codes (`badDate`, `outOfBounds`, `notFinite`, `badShape`, `tooMany`, `outOfOrder`). Deep-frozen inputs never throw; two calls give deep-equal results; there is no clock or randomness, and `today` is injected.
- [ ] Privacy: every function takes one person's inputs only; nothing accepts or returns a member id. Cross-member isolation is proven in 025d.
- [ ] pt-PT copy / a11y: N/A here. The domain emits English codes, and 025e maps them to catalog strings.
- [ ] Token budget: no MCP change here. `JSON.stringify(planFitSummary(max fixture))` is at most 1,400 characters, so 025d's full digest stays small.

## Design
- **Domain (pure)**, `packages/domain/src/plan-fit/`:
  - `types.ts`: `Observation`, `EstimateInput`, `TrainingLoad`, `LoggedWeek`, `PlanFitKind`, `PlanFitStatus { kinds: { kind, since, slot? }[], planVersion }`, `PlanFitPrefs`, `PlanFitDoc`, `PlanFitSummary`, `QuestionCode`. All are `readonly`.
  - `bounds.ts`: `PLAN_FIT_BOUNDS = { enterPct 0.10, exitPct 0.05, enterDays 21, exitDays 14, slotEnter 0.6, slotExit 0.4, slotWeeks 3, slotClearWeeks 2, minLoggedPerWeek 4, snoozeDays 28, horizonDays 182, timelineCap 52, trendWeeks 6 }`.
  - `observe.ts`, `evaluate.ts` (the replay state machine, about 90 lines), `mute.ts`, `summary.ts`, `validate.ts` and `index.ts`, re-exported from `src/index.ts`. It reuses `src/dates.ts`, `src/result.ts` and 020's `dailyTargetsFor`.
- **API / MCP / DB / UI**: none in 025c (025d, 025e).
- **Files** (about 300 lines of source and 300 of tests): the above, plus `src/plan-fit/{evaluate.property,observe,mute,summary,validate}.test.ts` and `test/arbitraries/plan-fit.ts` (synthetic plans and estimates only). Docs: `docs/domain-model.md` (PlanFit section), `docs/decisions.md` (the ADR below), `docs/backlog.md` (the split) and `docs/progress.md`.

### Decided for 025d (storage, API, MCP field; critical; deps 025c, 022, 013b)
- **Migration** (create-only): `plan_fit` (`person` scope), with `person_id uuid NOT NULL UNIQUE FK → person ON DELETE CASCADE`, `doc jsonb NOT NULL`, `rev integer NOT NULL DEFAULT 0`, timestamps, and the `CHECK`s from 029b. It is added to `TABLE_SCOPE` and `ROW_ARBITRARIES`. Access is only through `sdb.own`.
- **Builder**: `server/plan-fit/inputs.ts` builds `observe` input from the caller's active plan version (022), `derivedComplete` from 025a's `partial` flags (omitted means no derived target is compared; amended in 025d review, stricter: a flag is `true` only when the derivation, computed on read, also rounds to the stored range, ADR-104), the 025b estimate and training routine (039 week override when present), and `logged` from 051 when present.
  - A person with no active plan or no estimate gets `{ visible: false }` and no row.
  - `today` is the Lisbon date (029b `localIsoDate`).
- **Routes** (session, `requireScope`, `no-store`; POST behind the origin guard):
  - `GET /api/me/plan-fit` returns 200 `{ enabled, view, summary | null }`. It appends a *changed* observation with 029b's CAS loop (3 retries, then it serves the in-memory result without writing), so an unchanged GET never writes.
  - `POST /api/me/plan-fit/actions { action: 'snooze' | 'reviewed' | 'enable' | 'disable' }` uses a strict body and returns the same shape. Errors are code-only (`PLAN_FIT_INVALID`, `PLAN_FIT_CONFLICT`).
- **MCP** (no new tool or action; `context` stays `readOnlyHint`):
  - **Brief**: the 013b digest's `pending` gains `{ k: 'planReview', why: PlanFitKind[], weeks }` only when `view.visible`. That costs about 30 tokens, and the digest stays ≤ 500.
  - **Full**: `detail: 'full'` adds `planFit: { kinds, muted, summary }` even while muted (≤ 450 tokens), so Claude can answer "o meu plano encaixa no treino?".
  - **Read only**: the MCP path appends the current observation in memory and never writes.
  - **Tool description**: `context` gets one more sentence (≤ 30 tokens): "pending.planReview: the plan may not fit current needs; suggest a review with the dietitian and the in-app summary; never propose targets or portions."
  - **Docs and budget**: update `docs/mcp-tools.md`. `budget-sources.ts` adds brief samples with all three kinds at max sizes, plus one full sample.
- **Privacy contract tests** (H1 = A + B, H2 = C):
  - Fixtures: A has a raised plan fit and B has no profile.
  - B's GET and digest contain no A kind, number or date, including with `?personId=A`, `x-person-id` or a body `personId`.
  - A's row is unchanged by any B or C call (snapshot diff).
  - A logger spy shows no summary number or date in any log line.
  - B's GET never creates a row.
  - A twin run (029b P2 style) shows B's responses are byte-identical whether or not A's plan fit is raised.
  - When A shares `goals`, B's projection of A's plan fit (`projectPlanFitForPeer`) holds at most the raised energy and protein kinds (`kind`, `since`). It never carries `slotOftenSkipped` or `slot`, with any switches on: those come from A's meal logs, which `goals` does not cover (amended in review, stricter). It also carries no `estProteinG`, `estKcal`, `method`, plan value or gap/trend percentage, because `estProteinG` alone gives A's weight back through the public g/kg bands (the summary is `self`-only, ADR-099).

### Decided for 025e (card, summary screen, share; not critical; deps 025d, 023)
- **`PlanFitCard`** is mounted at the top of Eu, and 034 mounts it on Hoje.
  - It is a `<section aria-labelledby>` on neutral surface tokens: no `role="alert"`, no warning or red colours, and a decorative icon with `aria-hidden` (safety 6).
  - Buttons: "Ver resumo para partilhar", "Já falei com a nutricionista" and "Agora não". Each is ≥ 44 px.
  - After an action the card collapses, focus moves to the Eu heading, and a polite status says "Combinado. Voltamos a verificar daqui a 4 semanas." (or "…quando o plano mudar.").
- **Card copy** (`planFit.*`, one line per raised kind):
  - Title: "Rever o plano com a nutricionista?"
  - Energy: "Com o treino das últimas semanas (cerca de {days} treinos por semana), a energia prevista no plano está abaixo do intervalo estimado há {weeks} semanas."
  - Protein: "A proteína prevista no plano está abaixo do intervalo estimado para treino de força há {weeks} semanas."
  - Skipped slot: "O {slot} tem ficado de fora na maioria dos dias registados. Pode não encaixar na rotina atual."
  - Fixed line: "São estimativas, com margem de erro. O plano da nutricionista continua a ser a referência e o Prato não o altera."
- **Summary screen** `/eu/plano/encaixe` ("Resumo para a nutricionista"):
  - `formatPlanFitSummary(summary, t)` (app code; numbers through `Intl.NumberFormat('pt-PT')`) renders plain text with these sections: Plano ativo (versão, desde, origem das metas); Estimativas (intervalos, método, fator de atividade, proteína g/kg); Treino; Evolução nas últimas semanas; Perguntas (first person, e.g. "O plano atual tem em conta cerca de {days} treinos por semana?"); and the footer "Gerado pelo Prato a partir do plano ativo e de estimativas. Não é aconselhamento médico. Não inclui registos de refeições nem dados de outras pessoas."
  - "Partilhar" uses `navigator.share({ title, text })` when `canShare` is available; "Copiar texto" uses the clipboard. There is no server link and no file.
  - A switch, "Avisar quando o plano parecer não encaixar", turns the card on or off.
  - The empty state reads "Nada a rever. O plano parece encaixar nas estimativas atuais."
- **Rules**: there are loading, error and offline states; the screen works at 360 px and axe is clean. A catalog test checks that no `planFit.*` string contains the deny-list words (`deves`, `tens de`, `falhaste`, `mau`, `má`, `culpa`, `come mais`, `aumenta`, `corta`), matched case-insensitively on word boundaries.
- **E2E**: a synthetic owner with a divergent fixture sees the card, opens the summary, copies it and snoozes, after which the card is hidden. In a second context, the partner sees no card or route result: plan-fit data is visible to the other member only if the subject shares that category (ADR-033); private by default, through 012b's projection.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs; timelines of ≤ 20 observations over ≤ 200 days, with mixed versions and `null`s):
  - F1, model-based: `evaluatePlanFit` equals a brute-force day-array reference implementation of AC4 and AC5.
  - F2, persistence: a raised kind always has ≥ 21 contiguous `above` days, under one plan version, ending on `since`.
  - F3, no flapping: two successive raises of the same kind are ≥ 35 days apart, and a gap oscillating strictly inside the band never changes state.
  - F4, one direction (AC6).
  - F5, reset: a version change turns every kind off on that day.
  - F6, provenance: each kcal or g value in the summary is in the set of input plan values and estimate bounds; each percentage is a multiple of 5 and ≤ the true gap; the JSON has no `id`, `name`, `weight` or `person` key.
  - F7, timeline: append is idempotent, `at` is strictly increasing, and the cap and horizon hold.
  - F8, mute: covers AC7, including that a new kind re-shows a `reviewed` card.
  - F9: purity on deep-frozen inputs.
- **Example tests** on a synthetic fixture (plan 2,000/2,200 kcal rest/training; estimate 2,500–2,900 rest and 2,800–3,200 training; 4 training days, so the gap floors to 20%): day 20 is not raised and day 21 is; a gap of exactly 0.10 raises and 0.0999 does not; 13 `clear` days stay raised and the 14th clears; an `estimated` plan target gives `unknown`; a week with 3 logged slots is `unknown`; `snooze` runs until day 28.
- **Contract / E2E**: none in 025c (025d, 025e). Coverage target is 100% for `plan-fit/`.

## Out of scope
Editing or drafting PlanRules from the check, and any suggested target or portion; a plan *above* the estimate; logged energy intake (photo or chat estimates are too uncertain, and calorie-first UX is a non-goal); the full dietitian report and `insights.dietitian_report` (v1.5, which reuses `PlanFitSummary`); push notifications, snoozing via MCP and PDF export.

## Risks / notes
- **Critical**: reviewers check that no export yields a target, that AC6 holds, and that the copy only suggests a conversation with the dietitian.
- **Uncertainty**: Mifflin-St Jeor predicts RMR within ±10% of measured values for more adults than other equations, but individual errors can be large (Frankenfield et al., J Am Diet Assoc 2005;105:775–789), and the activity factor adds more. Measuring from the estimate's *lower* bound, with a 10% margin and 21 days of persistence, keeps false prompts rare.
- **Lazy observations**: when the app is not opened, the last observation is carried forward. A change is first recorded when it is first seen, which can only delay a raise.
- The thresholds live in one `PLAN_FIT_BOUNDS`; changing them needs an ADR. Fixtures are synthetic. Never read `data/`.

### Owner questions (defaults applied, recorded in the ADR)
1. Thresholds: raise when the plan is ≥ 10% below the estimate's lower bound for 21 days; clear below 5% for 14 days. **Default: yes.**
2. "Agora não" snoozes 4 weeks; "Já falei com a nutricionista" mutes until the plan version changes or a new kind appears. **Default: yes.**
3. The shareable summary leaves out body weight (it shows the method, activity factor and g/kg instead). **Default: leave it out.**
4. The check is on by default, with a switch to turn it off. **Default: on.**

## Proposed ADR
**ADR-099: Plan-fit check — signals, hysteresis and surfaces** (spec 025c; implemented by 025c–e).
- **Signals and thresholds**: the energy and protein signals compare the plan (dietitian or derived targets only) with the estimate's *lower* bound, weekly-weighted by training days. They raise at ≥ 10% for 21 days and clear below 5% for 14 days. A plan change or missing data resets them. A skipped-slot signal comes from 051 (≥ 60% for 3 weeks, clears below 40% for 2). Nothing ever signals a plan above the estimate.
- **Storage and computation**: a lazy observation timeline of change points is stored per person in a single `plan_fit` jsonb document (the ADR-016 pattern). The MCP path never writes.
- **Surfaces**: a card in Eu (and Hoje from 034), and a plain-text summary shared through Web Share or the clipboard, with no server link and no body-weight field (still measurement-grade: g/kg and the protein range give the weight back). MCP gets only a `pending.planReview` entry and the full-detail summary in `context`, with no new tool. Snoozing lasts 4 weeks; "reviewed" holds until the plan version or the kinds change.
- **Why**: conservative and explainable, with no flapping. It defers to the dietitian (safety 2, 3b), keeps the token cost near zero, and nothing is shared without an explicit action by the user.
- **Alternatives**: stateless reconstruction from dated inputs (rejected: the 025b routine isn't versioned); a new MCP tool or action (rejected: token budget); comparing against the estimate midpoint (rejected: too many false prompts); flagging plans above the estimate (rejected: it could nudge toward deficits).

## Owner decisions (2026-11-30, issue #35)
- **Q1–Q4:** defaults (10% / 21 days to show, < 5% / 14 days to clear; "Agora não" = 28 days; "Já falei" until plan or signal kinds change; no body weight in the summary; on by default with an off switch).
- **New signal from 025b (ADR-038): goal consistency.** When the person has stated a goal, check qualitatively whether the active plan is consistent with it, using the same hysteresis and neutral card. Example: muscle gain needs plan energy not below the maintenance floor and protein within 1.6–2.2 g/kg. The check never proposes goal-adjusted numbers and never flags a plan for being above the estimate.
