---
id: 025b
slug: measurements-estimated-targets
milestone: M2
critical: true         # nutrition math that drives recommendations (025c, planner context) + person-private health data (safety 3b, 10)
deps: [020, 012]       # domain needs only 020's Target/PLAN_BOUNDS; 025a is needed by the UI follow-up (025b2), not here
blocked_on: ""
---

# 025b — Measurements + estimated targets: domain (persistence, API, UI, MCP decided for 025b1–b3)

The full item (pure estimate maths, two person tables, API, "Eu → Medições" screen, MCP entry) is about 1,500 changed lines, so it splits like 012: **025b** (this build: pure domain, ~330 src + ~300 tests), **025b1** (persistence + API, critical), **025b2** (screens pt-PT, not critical), **025b3** (MCP actions, critical: MCP + health data). Their designs are settled below. 025c (domain) needs only this item; its server builder needs 025b1. Sub-ids use the `025b<n>` form because the parallel 025c spec took 025d/025e. The split is to be recorded in `docs/backlog.md` (not edited by this spec).

## Goal
The plan may give portions but no energy/protein targets, and 025c must tell when the plan no longer fits the training load. This item gives one trusted, pure way to turn a person's measurements and training routine into **estimated** daily energy and protein targets for rest and training days, as ranges built from published equations, labelled `estimated` with a review status, never below BMR, never written into PlanRules (safety 2, 3b). Designed per person, not per role (ADR-018).

## Acceptance criteria
- [ ] AC1 Measurement validation. `validateMeasurement(m, today)` accepts `{ date, weightKg?, bodyFatPct?, waistCm? }` with ≥ 1 value; bounds (`ESTIMATE_BOUNDS`): weight 30–250 kg step 0.1, body fat 3–60 % step 0.1, waist 40–200 cm step 0.5, date a real `IsoDate` in [2000-01-01, today]. Violations give `outOfBounds`/`badStep`/`notFinite`/`badDate`/`futureDate`/`emptyMeasurement` at the field path, with numeric params only.
- [ ] AC2 Profile validation. `validateEstimateProfile(p, today)`: `sex: 'female' | 'male'` (equation input), `birthYear` integer with age 18–100 (else `outOfBounds` at `birthYear`; no estimate for minors), `heightCm` 120–230 step 0.5, `dailyActivity: 'seated' | 'mixed' | 'onFeet'`, `trainingDay: { kind: 'crossfit' | 'strength' | 'run' | 'teamSport' | 'other'; minutes: int 10–240; intensity: 'moderate' | 'vigorous' }[]` with ≤ 3 sessions and ≤ 300 min total (`tooMany`, `outOfBounds`), and `trainingDaysPerWeek` int 0–7 (0 iff `trainingDay` is empty, else `inconsistent`; consumed by 025c's weekly mix).
- [ ] AC3 Inputs. `referenceWeight(entries)` = mean of weights dated within the 7 days ending at the latest weight entry; body fat is used only if its latest entry is ≤ 30 days before that date. Age = `year(today) − birthYear − 0.5`.
- [ ] AC4 BMR methods (kcal/day, golden tests ±0.5 kcal):
  - Mifflin-St Jeor, always: `10·kg + 6.25·cm − 5·age + (male ? 5 : −161)`.
  - ten Haaf & Weijs (weight-based, recreational athletes), when `trainingDay` is non-empty: `11.936·kg + 587.728·m − 8.129·age + 191.027·(male ? 1 : 0) + 29.279`.
  - Cunningham, when body fat is usable: `500 + 22·FFM`, `FFM = kg·(1 − bf/100)`.
  - Golden G0 (equation functions take age directly): male, 80 kg, 180 cm, age 35 → MSJ 1755.0, ten Haaf 1948.6; bf 20 % → Cunningham 1908.0.
- [ ] AC5 Energy range per day type. `PAL = { seated: [1.40, 1.55], mixed: [1.55, 1.70], onFeet: [1.70, 1.85] }` (non-exercise baseline, incl. TEF). Session net kcal = `(MET − 1) · kg · minutes/60` with `MET[kind][intensity] = [lo, hi]` from `ESTIMATE_BOUNDS.met` (Design). Rest = no sessions; training = the `trainingDay` sessions summed. Then:
  - `min = min_m(bmr_m)·PAL.lo + Σsess.lo`, `max = max_m(bmr_m)·PAL.hi + Σsess.hi`;
  - if `max − min < 0.20·mid` (mid = (min+max)/2) widen to `[mid·0.9, mid·1.1]` (individual equation error ≈ ±10 %);
  - floor: `min ≥ ceil(max_m bmr_m)` (never below BMR, safety 3b);
  - round `min` down and `max` up to 10 kcal. Golden G1 (male, 80 kg, 180 cm, birthYear 1990, today 2026-06-01 → age 35.5, MSJ 1752.5, ten Haaf 1944.5, no bf, seated, one 60-min vigorous crossfit): rest 2450–3020, training 2850–3540 (no widening needed).
- [ ] AC6 Protein range (same on both day types). g/kg `[1.6, 2.2]` if any session is `crossfit`/`strength`; `[1.4, 2.0]` if only other kinds; `[0.83, 1.2]` with no sessions. × reference weight, min floored / max ceiled to 5 g. G1 → 125–180 g.
- [ ] AC7 Output. `estimateTargets({ profile, entries, review, today })` returns `Result<Estimate, 'needsInput' | 'invalid' | 'unavailable', EstimateIssueCode>`. `Estimate = { daily: { rest: { kcal: Target; proteinG: Target }; training?: … }, bmr: { min, max, methods: ('msj' | 'tenHaaf' | 'cunningham')[] }, basis: { weightKg, weightDate, bodyFatUsed, ageYears, pal: [lo, hi], proteinGPerKg: [lo, hi], trainingDaysPerWeek }, flags, reviewKey }`. Every `Target` has `source: 'estimated'`, `min < max` (020 `estimateNotRange` never fires), `method: 'estimate-v1'`. `training` is absent when `trainingDay` is empty (020 `dailyTargetsFor` then falls back to rest). Missing profile/weight → `needsInput` with `missing` issues at `profile`/`weight`; any target outside 020 `PLAN_BOUNDS` (e.g. kcal > 6000, protein > 400 g) → `unavailable` with `outOfBounds`, never clamped.
- [ ] AC8 Flags (neutral, informational): `staleWeight` (reference weight > 60 days old), `bodyFatIgnored` (bf older than AC3 window), `methodsDisagree` (bmr spread > 20 % of mean), `ageExtrapolated` (ten Haaf used at age > 35, its validated range is 18–35).
- [ ] AC9 Review status. `reviewSnapshot(estimate)` returns `{ key, weightKg, bodyFatPct | null }`; `key` is a canonical string of `estimate-v1`, sex, birthYear, heightCm, dailyActivity, trainingDaysPerWeek and sorted sessions (no measurements). `reviewStatus = 'confirmedByDietitian'` iff the stored review's `key` equals the current one, `|Δweight| ≤ 2 kg` and body-fat use is unchanged with `|Δbf| ≤ 2` points; otherwise `'pending'`. A new weighing within 2 kg keeps the confirmation; a profile or method change resets it.
- [ ] AC10 Authority. The `estimates/` module imports only types and `PLAN_BOUNDS` from `plan-rules/`; it never imports `saveDraft`/`activateDraft` nor returns `PlanRulesContent` (a test reads the import list).
- [ ] Privacy: inputs and outputs carry no `personId`, name or free text; issues carry code, path and numeric params only (020 P4 marker test). Persistence privacy is 025b1.
- [ ] pt-PT copy / a11y: N/A here (codes only); catalog keys and copy decided for 025b2 below.
- [ ] Token budget: N/A here; 025b3's budget is set below.

## Design
- **Domain (pure)** `packages/domain/src/estimates/`: `types.ts`, `bounds.ts` (`ESTIMATE_BOUNDS`, `PAL`, `MET`, `PROTEIN_G_PER_KG`, windows, `ESTIMATE_METHOD = 'estimate-v1'`), `validate.ts` (AC1–2), `bmr.ts` (AC4), `energy.ts` (AC5), `protein.ts` (AC6), `estimate.ts` (AC3, AC7–8), `review.ts` (AC9), `index.ts`; re-export from `src/index.ts`. Uses `Result`/`Issue` (ADR-017), `IsoDate`/`daysBetween` from `src/dates.ts`, `Target`/`PLAN_BOUNDS` from 020. No clock: `today` is injected.
- **MET table** (2024 Adult Compendium, net of 1 MET at rest): crossfit moderate [5.0, 6.0] (02035, 02050), vigorous [6.0, 7.5] (02050, 02040); strength [3.5, 5.0] (02054, 02052) / [5.0, 6.0] (02052, 02050); run [7.5, 9.3] (12020, 12050) / [9.3, 11.8] (12050, 12080); teamSport [6.3, 7.8] (15562, 15195) / [8.0, 9.5] (15330, 15605); other [3.0, 6.0] / [6.0, 8.0] (WHO moderate/vigorous MET bands).
- **API / MCP / DB / UI**: none in 025b (see below).

### Decided for 025b1 (persistence + API, critical)
- **Tables** (both `person` in `TABLE_SCOPE`, `ON DELETE CASCADE`, create-only migration `NNNN_measurements`; new tables rather than `nutrition_profile` columns because 010's lint rejects `ADD CONSTRAINT` on an existing table and estimates must work without a dietitian plan):
  - `body_measurement (id, person_id, measured_on date NOT NULL, weight_g int NULL CHECK 30000–250000, body_fat_permille smallint NULL CHECK 30–600, waist_mm smallint NULL CHECK 400–2000, source text NOT NULL CHECK IN ('app','claude'), timestamps)`, `UNIQUE (person_id, measured_on)`, `CHECK` ≥ 1 value non-null. Integers in fixed point; one entry per day; history kept until the person deletes it (066).
  - `estimate_profile (id, person_id UNIQUE, sex, birth_year smallint, height_mm smallint, daily_activity, training_days_per_week smallint, training_day jsonb DEFAULT '[]' CHECK array, review jsonb NULL CHECK object, timestamps)`, all NOT NULL except `review`, with CHECKs mirroring AC2.
  - `ROW_ARBITRARIES` gain both, so 012's P7 covers them.
- **Routes** (all `/api/me/*`, `requireSession` + `requireScope`, `sdb.own` only, same-origin guard on writes, `cache-control: no-store`, 16 KiB body limit): `GET /api/me/measurements?limit≤400` (newest first, `{ entries: [{ date, weightKg, bodyFatPct, waistCm }] }`); `PUT /api/me/measurements/:date` (upsert: update, else insert, one retry on `23505`); `DELETE /api/me/measurements/:date` (204, idempotent); `GET`/`PUT /api/me/estimate-profile`; `GET /api/me/estimates` → `{ status: 'ok', estimate } | { status: 'needsInput', missing } | { status: 'unavailable' }`; `POST /api/me/estimates/review { confirmed: boolean }` stores or clears `reviewSnapshot` (app session only; MCP cannot). Errors: 400 `{ code: 'MEASUREMENT_INVALID' | 'PROFILE_INVALID', issues }`, 404 none (empty results instead). Logs: route + status only, never values.
- **Privacy tests** (`seedHouseholds`): A's writes never appear in any C response, and are visible to the other member only if the subject shares that category (ADR-033); private by default (012b's projection), so with A's switches off they never appear in any B response; twin run with and without A's data gives byte-identical B responses; forged `personId` in body/query/header is ignored; a log spy never sees a weight; deleting A cascades only A's rows.

### Decided for 025b2 (screens, not critical)
- "Eu → Medições": add/edit/delete a dated entry, list + simple trend line (no colours for up/down, no goal weight, no streaks; safety 6–7). "Eu → Perfil para estimativas": the AC2 fields. Targets card shows dietitian / derived (025a) / estimated side by side, each with its source badge; estimates as ranges only (`2450–3020 kcal`, `125–180 g`), label **"estimativa · rever com a nutricionista"**, the fixed line "Não é aconselhamento médico. As porções da nutricionista prevalecem.", methods and flags on tap, and a "A nutricionista reviu" switch (AC9). 44 px, 360 px, axe; e2e for entry → estimate → review; the card and route data are visible to the other member only if the subject shares that category (ADR-033); private by default, through 012b's projection.

### Decided for 025b3 (MCP, critical)
- Replace the `athlete (owner only)` row in `docs/mcp-tools.md` with a per-person `body` tool: actions `status` (brief: ranges, review status, last entry date; ≤ 250 tokens) and `measure` (`date?`, `weightKg?`, `bodyFatPct?`, `waistCm?`, or `profile`), `source: 'claude'`. It never sets review status. Definition ≤ 200 tokens; token-budget test stays green.

### Seed path
The owner's real values are entered by the owner in the app (025b2) or by telling their own Claude (025b3). Nothing is read from `data/` by code or agents and nothing is committed; no seed script is needed for a handful of numbers (supersedes the backlog note).

### Proposed ADR — Estimated targets: methods, ranges and review
- **Decision**: maintenance-only estimates (no deficit/surplus goal; that is the dietitian's call). BMR = hull of Mifflin-St Jeor (always), ten Haaf & Weijs weight-based (if the person trains) and Cunningham (if a recent body-fat value exists). TEE = BMR × non-exercise PAL band + net session energy `(MET − 1)·kg·h` from the 2024 Compendium. Range = interval hull, widened to ≥ ±10 % around the midpoint, floored at the highest BMR, rounded outward. Protein 1.6–2.2 g/kg for strength/CrossFit, 1.4–2.0 for other training, 0.83–1.2 untrained, same on both day types. Review is a person claim stored as a snapshot and stays valid across ±2 kg/±2 pt changes. Measurements and the estimate profile are two new person tables.
- **Sources**: Mifflin et al., Am J Clin Nutr 1990;51:241–7. Frankenfield et al., J Am Diet Assoc 2005;105:775–89 (MSJ within ±10 % of measured RMR most often). ten Haaf & Weijs, PLoS One 2014;9:e108460 (Cunningham 500 + 22·FFM best in recreational athletes; new weight-based equation, kJ coefficients ÷ 4.184). Martinho et al., Biol Sport 2023;40(3) (MSJ underestimates CrossFit athletes by ~100 kcal; ten Haaf acceptable). FAO/WHO/UNU 2004, Human energy requirements (PAL bands 1.40–1.69 / 1.70–1.99 / 2.00–2.40). Herrmann et al., J Sport Health Sci 2024;13:6–12 (2024 Adult Compendium). Jäger et al., JISSN 2017;14:20 (1.4–2.0 g/kg). Morton et al., Br J Sports Med 2018;52:376–84 (plateau 1.6, upper CI 2.2). Thomas et al., ACSM/AND/DC 2016, Med Sci Sports Exerc 48:543–68 (1.2–2.0). EFSA 2012 protein DRV (PRI 0.83 g/kg).
- **Why**: MSJ alone under-reads trained people; a hull of validated equations plus an explicit ±10 % floor shows the real uncertainty (safety 5) instead of false precision. Session METs fit CrossFit-style days better than one whole-day PAL multiplier. **Alternatives**: single PAL multiplier (1.725 etc.: hides training/rest difference); Katch-McArdle (370 + 21.6·FFM, near-identical to Cunningham); Harris-Benedict (less accurate, Frankenfield 2005); per-kg lean mass protein (needs reliable body fat).

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs, `test/arbitraries/estimates.ts`): E1 every valid input gives `ok` or `unavailable`, never throws, deep-frozen input unchanged, deterministic. E2 `min < max`, `kcal.min ≥ max(bmr)` for both day types. E3 training ≥ rest (both ends) and equal when sessions are empty. E4 monotonic: more minutes or vigorous instead of moderate never lowers either end; higher weight never lowers protein or kcal. E5 relative width ≥ 0.2 before rounding unless the BMR floor raised `min`; rounding is outward (min multiple of 10/5 ≤ unrounded). E6 adding body fat only adds `cunningham` and keeps the result a hull. E7 review: same key and |Δ| within tolerance ⇒ confirmed; any key-field change ⇒ pending. E8 single-fault injection on AC1–2 yields exactly that code+path. E9 `§`-marker: no string input appears in `JSON.stringify(result)`.
- **Example tests**: G0, G1, female MSJ (−161), minor rejected, `staleWeight` at 61 days, `bodyFatIgnored` at 31 days, `unavailable` at 250 kg × 2.2 g/kg, import-list test (AC10).
- **Contract / E2E**: none in 025b (025b1, 025b2, 025b3). Coverage of `estimates/` 100 %.

## Out of scope
DB, API, screens, MCP (025b1–b3); plan-fit comparison (025c); carbs/fat/fibre estimates; goal-based adjustments; week-specific training days (039 picks the day type); Apple Watch energy; minors, pregnancy and lactation (no estimate; copy points to the dietitian).

## Risks / notes
- Critical: reviewers check the floor (never below BMR), the outward rounding, that nothing writes PlanRules, and that ranges are never collapsed to a point in display.
- Consumer-scale body fat is noisy (±3–5 points); that is why Cunningham only widens the hull and stale values are dropped.
- Protein per kg of total weight overstates needs at high body fat; the `unavailable` bound and the review label cover v1; a lean-mass basis needs its own ADR.
- Fixtures are synthetic. Never read `data/`.

## Owner decisions (2026-11-30, issue #35, ADR-038)
- **Q1 (goal adjustments):** estimates stay **maintenance-only**. The person may also record a **goal**, a closed list such as "ganhar massa muscular", "recomposição", "desempenho" or "manutenção", with an optional sport context such as "melhorar halterofilismo". No goal-adjusted numbers are shown. Instead, 025c checks qualitatively whether the active plan is consistent with the stated goal (e.g. muscle gain: plan energy not below the maintenance floor, and protein within 1.6–2.2 g/kg). If it isn't, 025c suggests talking to the dietitian, using the same neutral card and summary. The goal is part of the `goals` sharing category (ADR-033).
- **Q2, Q4, Q6, Q7:** defaults.
- **Q3 (input):** manual entry (025b2) and Claude (025b3), plus a new item **025b4: import the InBody app's CSV export**. Map the supported fields (weight, body fat %, fat mass, skeletal muscle mass, fat-free mass, waist-hip ratio, visceral fat level, BMR as measured by the device as a reference only, and others the format provides) into dated `body_measurement` entries. Unknown columns are ignored and listed. The import is idempotent per date, with a preview before saving. The CSV is parsed and discarded, never stored.
- **Q5 (body-fat recency):** body-composition readings are usable for **up to 90 days** (not 30), with three rules:
  - If body weight has changed by more than 3 kg since that reading, it is treated as stale.
  - Readings older than 30 days widen the range progressively (never narrow it).
  - The estimate shows the reading's age ("composição corporal de há N dias").
- **General owner rule (ADR-038):** estimates are welcome when they are well tagged and visible, with their label, method and uncertainty discoverable.
