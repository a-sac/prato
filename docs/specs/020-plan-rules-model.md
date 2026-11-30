---
id: 020
slug: plan-rules-model
milestone: M2
critical: true         # nutrition math that drives recommendations + plan authority (safety 2, 3)
deps: [001]
blocked_on: ""
---

# 020 — Domain: PlanRules model, validation, tolerance, versioning

## Goal
Every later feature (import 022, review 023, derived targets 025a, planner 030, compliance, "Ajustar" 037) needs one trusted, pure representation of the dietitian's plan: slots with exchange targets, exchange groups and their equivalents, daily targets (training vs rest day), rules, and a tolerance. This item defines that model in `packages/domain`, a validator that bounds-checks every number before anything is stored or used (CLAUDE.md rule 2), the tolerance maths, and a version lifecycle where Prato can only save **drafts** and only an explicit activation turns a draft into the active plan (safety 2). There is no DB, API, MCP or UI here.

## Acceptance criteria
- [ ] AC1 Valid plan. Given any content built by the synthetic arbitrary within `PLAN_BOUNDS`, When `validatePlanRules(content)` runs, Then `ok === true` and `errors` is empty.
- [ ] AC2 Numbers. Given any number field that is NaN, ±Infinity, negative or outside `PLAN_BOUNDS` (e.g. equivalent `grams` ≤ 0 or > 1000, `portions` ≤ 0, > 20 or not a multiple of 0.25, daily kcal < 800 or > 6000, protein > 400 g, tolerance `pct` outside [0, 0.25]), When validated, Then `ok === false` with an issue `{ code: 'outOfBounds' | 'notFinite' | 'badStep', path }` whose `path` points at that field (e.g. `slots[1].exchanges[0].portions`).
- [ ] AC3 Structure. Given a slot exchange that references an unknown group, duplicate group/rule ids, a group with no equivalents, a duplicate food inside a group, two slots of the same `kind` sharing a `dayType`, a slot with an empty `dayTypes`, a `count` rule with neither `min` nor `max` or with `min > max`, a target with `min > max`, or more than the structural caps (20 groups, 60 equivalents per group, 12 slots, 40 rules), When validated, Then each case yields its own error code (`unknownGroup`, `duplicateId`, `emptyGroup`, `duplicateFood`, `slotClash`, `emptyDayTypes`, `ruleNoBound`, `minAboveMax`, `tooMany`) at the right path.
- [ ] AC4 Strings. Given a name/food/measure longer than 80 chars, a rule text longer than 200, notes longer than 500, a blank (whitespace-only) required string, or a slug not matching `^[a-z0-9-]{1,40}$`, Then errors `tooLong`, `blank` or `badSlug`.
- [ ] AC5 Estimates (safety 3b). Given a target with `source: 'estimated'` and `min === max`, Then error `estimateNotRange`.
- [ ] AC6 Warnings never block. Given daily kcal in [800, 1200) → warning `lowDailyEnergy`; Given a target set where the Atwater energy of the macro midpoints (4·P + 4·C + 9·F + 2·fibre) differs from the kcal midpoint by > 15% → warning `macroEnergyMismatch`. Then `ok` stays `true` when there are no errors.
- [ ] AC7 Tolerance. Given a target `{min, max}` and `pct`, When `toleranceBand(target, pct)` runs, Then it returns `{ lo: max(0, min·(1−pct)), hi: max·(1+pct) }`, and `effectiveTolerance(content)` returns `content.tolerance.pct` or the default 0.10 when absent. `count` rule minimums are hard floors: no helper widens them by the tolerance (safety 3, "no suggestion below the plan's minimums").
- [ ] AC8 Day type. Given content without `daily.training`, When `dailyTargetsFor(content, 'training')` runs, Then it returns `daily.rest`. `slotsFor(content, dayType)` returns only the slots whose `dayTypes` include it, in canonical slot order.
- [ ] AC9 Drafts only. Given a person's version history, When `saveDraft(history, personId, input)` runs with valid content, Then it creates a draft (`version = max + 1`, `basedOn = active?.version ?? null`), or, if that person already has a draft, replaces that draft's content/source/`updatedAt` and keeps its id and number. Content with any error is rejected with `{ ok: false, error: 'invalid', issues }`, and nothing changes. `saveDraft` never changes an `active` or `superseded` version.
- [ ] AC10 Explicit activation. Given a valid draft, When `activateDraft(history, personId, { draftId, effectiveFrom, at })` runs, Then the draft becomes `active` with `activatedAt = at` and `effectiveFrom` set, the previous active becomes `superseded`, and the content of both is unchanged. It fails with `notFound`, `notDraft`, `invalid` (revalidated), `badDate` (not a real `YYYY-MM-DD` date) or `effectiveFromBeforeActive` (earlier than the current active's `effectiveFrom`). `activateDraft` is the only exported function that produces `status: 'active'`.
- [ ] AC11 Immutability. No exported function mutates its input (deep-frozen inputs never throw). There is no update path for non-draft versions. Editing an active plan means `saveDraft` with `basedOn` = that version (PRD scenario 2).
- [ ] Privacy: every version carries `personId`. `saveDraft`/`activateDraft`/`activeVersion` take the acting `personId`, consider only that person's versions, and return `personMismatch` with no changes if `draftId` belongs to another person. Validation issues carry only `code`, `path` and numeric `params`, never plan text (names, foods, notes), so error messages and logs cannot leak plan content.
- [ ] pt-PT copy / a11y: N/A in this item. The domain emits stable English issue codes; 023 maps them to pt-PT in `apps/app/src/i18n/pt-PT.ts`. No UI.
- [ ] Token budget (if MCP): N/A (no MCP change). The structural caps in AC3 bound the size of what 022's brief `plan_rules.get` digest has to summarise.

## Design
- **Domain (pure)**, new folder `packages/domain/src/plan-rules/`:
  - `types.ts`:
    - `DayType = 'training' | 'rest'`.
    - `SlotKind = 'breakfast' | 'midMorning' | 'lunch' | 'afternoonSnack' | 'dinner' | 'supper' | 'preWorkout' | 'postWorkout'`, plus `SLOT_ORDER`.
    - `Target { min; max; source: 'dietitian' | 'derived' | 'estimated'; reviewStatus: 'pending' | 'confirmedByDietitian'; method? }`. A point target has `min === max`.
    - `MacroTargets = Partial<Record<'kcal' | 'proteinG' | 'carbsG' | 'fatG' | 'fibreG', Target>>`.
    - `Equivalent { food; grams; measure?; foodId? }`. `foodId` is filled by 021/025a.
    - `ExchangeGroup { id; name; equivalents }`.
    - `Slot { kind; dayTypes; exchanges: { groupId; portions }[]; targets?; notes? }`.
    - `Rule = { kind: 'count'; id; subject: { type: 'group' | 'tag'; id }; per: 'day' | 'week'; min?; max?; text } | { kind: 'note'; id; text }`.
    - `PlanRulesContent { groups; slots; daily: { rest; training? }; rules; tolerance?: { pct }; notes? }`.
    - `PlanRulesVersion { id; personId; version; status: 'draft' | 'active' | 'superseded'; basedOn: number | null; source: 'pdf' | 'images' | 'manual' | 'claude'; effectiveFrom: IsoDate | null; createdAt; updatedAt; activatedAt: string | null; content }`.
    - All of these are `readonly`.
  - `bounds.ts`: `PLAN_BOUNDS` (one exported const holding every numeric/string/count limit used above, so tests and 023 read the same values) and `DEFAULT_TOLERANCE_PCT = 0.10`. Count rules are integers: 0–20 per day, 0–70 per week. Slot kcal is 0–2500.
  - `validate.ts`: `validatePlanRules(content): ValidationResult = { ok; errors: Issue[]; warnings: Issue[] }`, with `Issue { code: IssueCode; path: string; params?: Record<string, number> }`. It reports all issues (it does not stop at the first) in a deterministic order.
  - `tolerance.ts`: `effectiveTolerance`, `toleranceBand`, `exchangeBand(portions, pct)`, `withinBand(value, band)`, `dailyTargetsFor`, `slotsFor`.
  - `versions.ts`: `activeVersion(history, personId)`, `saveDraft(history, personId, { id, content, source, at })`, `activateDraft(history, personId, { draftId, effectiveFrom, at })`. Both mutators return `Result<{ history; changed }, VersionError>`. `changed` lists the versions the caller must persist (010/022 do the IO). Ids and timestamps are injected, with no clock and no randomness. Malformed history (more than one active or draft per person, duplicate numbers) returns `corruptHistory`.
  - `index.ts`, plus `src/result.ts`: `Result<T, E> = { ok: true; value: T } | { ok: false; error: E; issues?: Issue[] }`. The planner (030) reuses it.
  - Re-export from `src/index.ts`.
- **Decisions** (land as the next free ADR number in this PR; ADR-017 already defines the shared `Issue`/`Result` types this spec must import):
  - Hand-written validator, no new dependency. Any boundary schema parsing (e.g. zod) belongs to 022.
  - Tolerance is one symmetric relative band. It applies to numeric targets and exchange portions only. Rule minimums are hard floors.
  - Out-of-bounds numbers are errors; implausible-but-possible values are warnings.
  - Each person has at most one open draft, and re-saving overwrites it.
  - Activation is immediate (no scheduled future plans). `effectiveFrom` may be backdated, but never earlier than the current active's.
  - Every stored version is valid.
- **API / MCP**: none (022). **DB**: none (010/022 map `PlanRulesVersion` to tables). **UI**: none (023).
- **Files**:
  - Source: `packages/domain/src/plan-rules/{types,bounds,validate,tolerance,versions,index}.ts`, `src/result.ts`, `src/index.ts`.
  - Tests: `src/plan-rules/{validate,tolerance,versions}.test.ts`, `packages/domain/test/arbitraries/plan-rules.ts` (fast-check arbitraries plus one hand-written synthetic plan).
  - Docs: `docs/decisions.md` (next free ADR number), `docs/domain-model.md` (status lifecycle and tolerance semantics), `docs/backlog.md`, `docs/progress.md`.
  - Estimate: about 330 lines of source and 270 lines of tests.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs each):
  - P1 validity: arbitrary valid content → `ok`, no errors (AC1).
  - P2 single-fault injection: take a valid plan and apply one fault from a catalog (each AC2–AC5 case) → `ok === false` and the expected `code`+`path` is present. Faults that are not injected never produce errors.
  - P3 purity and determinism: deep-frozen input never throws. Two runs give deep-equal results. The input is unchanged afterwards.
  - P4 no content leak: every string field gets a `"§"` marker prefix; `JSON.stringify(result)` contains no `"§"`, for valid and invalid plans alike.
  - P5 tolerance: the band contains `[min, max]`; `lo ≥ 0`; `pct = 0` gives `[min, max]` exactly; `lo` does not increase and `hi` does not decrease as `pct` grows; `withinBand` is true for every value in `[min, max]`.
  - P6 lifecycle (`fc.commands` or reducing an op array over two synthetic person ids, with random save/activate/cross-person ops). After every step:
    - ≤ 1 active and ≤ 1 draft per person.
    - Version numbers are unique and increase per person.
    - Statuses only move draft → active → superseded.
    - Non-draft content is byte-identical to its snapshot.
    - Successive actives have non-decreasing `effectiveFrom`.
    - Any op with another person's `draftId` returns `personMismatch` and leaves the history deep-equal.
  - P7 day type: training falls back to rest; `slotsFor` is a subsequence of `SLOT_ORDER` filtered by `dayTypes`.
- **Example tests**: the synthetic fixture validates clean. Separate examples cover `lowDailyEnergy`, `macroEnergyMismatch` (boundary at exactly 15%), `estimateNotRange`, `badDate` (`2026-02-30`), `effectiveFromBeforeActive`, `corruptHistory`, and re-saving a draft (keeps its id and number).
- **Contract tests**: none (no API/MCP). 022 adds the "MCP cannot activate" contract test.
- **E2E**: none (no UI). Domain coverage stays ≥ 90% (target 100% for `plan-rules/`).

## Out of scope
- DB tables and migrations, the `plan_rules` MCP tool and import prompt (022), the review/diff/editor screen and pt-PT issue messages (023).
- Version diffing (023). Food composition and derived targets (021, 025a). Estimated targets (025b). Supplements (025).
- Compliance scoring and "meals that no longer fit" after activation (planner/compliance items). Discarding drafts (a DB delete in 022/023).

## Risks / notes
- **Critical**: this is the authority boundary. Reviewers check that no export other than `activateDraft` can yield `active`, and that the tolerance never relaxes a rule minimum.
- Bounds are a plausibility net for model-provided numbers, not dietetic advice. A real plan that trips an error needs an ADR to change `PLAN_BOUNDS`, not a bypass.
- Rounding: there is no rounding in validation. `badStep` uses an epsilon (1e-9) so that 0.25 multiples entered as decimals pass.
- Fixtures are synthetic only. Never read `data/` (024 seeds the real plan privately).
- Size: if the diff exceeds ~650 lines, move `versions.ts` and P6 into a follow-up item 020a (same branch prefix) and land the model, validation and tolerance first.
