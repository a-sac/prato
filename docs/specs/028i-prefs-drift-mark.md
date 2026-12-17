---
id: 028i
slug: prefs-drift-mark
milestone: M2
critical: true         # computes person-private allergy/intolerance/exclusion hits on shared cells (privacy boundary between members) and is a safety signal (allergens in a stored week); 028i1 critical, 028i2 not
deps: [028b]           # 028i1 028b · 028i2 028i1 (028c makes allergies user-settable; the mark works for any stored prefs)
blocked_on: ""
---

# 028i — Private mark on the viewer's own cells when a stored week no longer fits their preferences

~780 changed lines with tests, split in two (table at the end). Background: spec 028 ("Stored weeks are not rewritten", owner question 10), ADR-110 (028b swap gate, 028e2 per-viewer `relaxed`), ADR-042 (hard vs soft, projections), DR-15/56/57.

## Goal
Stored weeks are never rewritten when someone changes their prefs (ADR-110). Today the only hint is the `replan` line in Preferências. This item marks, **for the viewer only**, the meals they eat in an already stored week that no longer fit their **current** prefs: a hard mark for an allergy, a strict intolerance, an excluded product, a `pass` or the weekly `smallOk` cap, and a quieter soft mark for "Prefiro evitar". The action is the existing swap or "Gerar de novo". Computed on read and never stored. No Claude usage and no MCP change.

## Acceptance criteria
- [ ] AC1 Domain (028i1). `prefsMarks({ viewer, eater, meals, personal, recipes, containsOfFood, start, today })` → `Readonly<Record<key, PrefsMarkCode>>`, with `PREFS_MARK_CODES = ['sensitivity', 'excluded', 'blocked', 'smallOkCap', 'avoid']` (closed, each ≤ 16 chars). `avoid` is soft and the rest are hard. Pure, total, keys sorted, at most one code per key. Priority: `hardHit`'s order (sensitivity, then blocked, then excluded), then `smallOkCap`, then `avoid`.
- [ ] AC2 What is judged (028i1). Lunch and dinner cells whose `eaters` include `viewer`, including leftovers and lunch boxes, plus the viewer's own personal meals. Other cells are never judged: the other member's individual or lunch-box cells stay unjudged even when a sharing switch shows their dish. Hard hits use `prepareEaters` and `hardHit` on the viewer's eater for recipes, and 030b's item food check (`foodHit`, exported, no copy) for personal-meal items. `smallOkCap` uses `checkWeek`'s order and cap (`cap ?? SMALL_OK_WEEKLY_CAP_DEFAULT`), extracted into one helper both call. The count covers the whole week, past days included, and every hit after the cap is marked. `avoid` is a recipe tag in `eater.avoidTags`. A single `smallOk` dish within the cap is never marked. Only keys dated ≥ `today` (injected clock) are returned. A cell whose recipe cannot be resolved gets no mark.
- [ ] AC3 Oracle agreement (028i1). With no personal meals, the keys marked `sensitivity`/`blocked`/`excluded` equal `checkWeek(week, input{eaters:[eater]}).personal[viewer]`'s keys with those codes (dated ≥ `today`). The first `smallOkCap` mark equals `checkWeek`'s `smallOkCap` key. Generated weeks get no hard marks: a `generateWeek` output checked with the same eater has no hard mark, so a hard mark appears only after prefs or recipe content change.
- [ ] AC4 API (028i1). `GET /api/weeks/:start` adds `mine.marks: Record<key, PrefsMarkCode>` (`{}` when none), and no other route changes. `viewOf` reads the viewer's prefs **once** through `ownFoodPrefs(sdb)` (`sdb.own`). That one read feeds both 033d's plan-fit badge (replacing `ownAvoidPrefs`) and `eaterFromPrefs(self, null, prefs, alias)`. The alias comes from rows already loaded (household rows' `bankId`, `resolveRefs`' copies), and recipes from `poolOf(rows)` + `refs.recipes` (hoisted, reused by fits). No other new statement: exactly one `food_prefs` SELECT per GET. For a viewer with diet data the count is unchanged (033d already reads prefs). For one without, it rises by exactly that one read, and `QUERY_BUDGET.week` in `server/perf/query-budget.test.ts` rises by at most 1, with a comment. The count stays independent of how many meals or marks there are. An invalid own prefs doc fails closed exactly as 028b: 500 with `prefs_doc_invalid:<codes>`, never a view without marks.
- [ ] AC5 Swap clears (028i1). Given A's cell marked hard, When A swaps it through `POST …/swap` (the 028b gate allows removing a stored offender), Then that key is unmarked and no new hard mark appears. A batch source and its leftovers, swapped together (032c), all lose their marks. Swapping out a dish over the `smallOkCap` lowers the count, and the remaining marks follow AC2.
- [ ] AC6 UI (028i2). In Semana, on a cell or personal meal the viewer eats with a mark:
  - **Hard**: `NoticeBox tone="warning"` (amber, the tone's own `TriangleAlert` icon `aria-hidden`, text, 4 px border; never danger or red), the same pattern as 032d's expired leftovers. The text is `marks.{code}`, plus `marks.swapHint` when the cell can be swapped and the app is online. The cell's existing "Trocar" button gets `aria-describedby` pointing at the mark text.
  - **Soft**: a neutral `Badge` with icon (`Info`) "Preferes evitar" in `OwnBadges`. There is no notice.
  - **Summary**: with ≥ 1 hard mark among dates ≥ today, one `Notice tone="warning"` under the drift notice shows `marks.summary` (plural) and `marks.private`. Soft marks never raise the summary.
  - Colour never carries the meaning alone (icon + text). The danger tone and tomato are never used.
- [ ] AC7 Prefs copy (028i2). `screens.prefs.replan` becomes the new text below. 028 owner question 10 is answered by this item.
- [ ] Privacy (028i1, twin tests both directions, A↔B):
  - (a) Marks use only the viewer's own prefs (`sdb.own`) and recipes of cells the viewer eats. `sdb.weekPlanning` is not called on GET.
  - (b) B's `GET /api/weeks/:start` body is byte-identical before and after any change to A's prefs: an allergen on a shared dish, an excluded food, a cap, an avoid tag, a `pass`. B's `mine.marks` is unaffected by A's prefs in every case.
  - (c) On a shared cell where both have a hit, each sees only their own code. A mark never carries a member id, sensitivity id, food id or tag, only the code.
  - (d) Marks live only under `mine`. They are never written: snapshots of `week_plan`, `week_plan_person` and `food_prefs` are equal before and after a GET.
  - (e) Marks are not in the MCP digests, the sample, the shopping list or export. A boundary test keeps `server/mcp/**` from importing `prefsMarks`. A future MCP week digest (035c) may carry only the caller's own marks.
  - (f) Logs hold no mark codes or keys.
  - (g) Household C sees no change.
- [ ] pt-PT copy / a11y (028i2): every string in `pt-PT.ts`, in tu form, sentence case and AO90. Wording is neutral: no "problema", "proibido", "não podes", "perigo". It is not medical advice and does not say a week is "seguro". Tap targets are ≥ 44 px (unchanged buttons). Long mark text wraps with no horizontal scroll at 360 px and 200 % text. Icons are `aria-hidden` and the text carries the meaning. axe is clean in light and dark with marks shown, and keyboard order reaches the mark and then "Trocar".
- [ ] Token budget: no tool, action, prompt or digest changes. `MCP_CAPABILITY_KEYS`, tool definitions and `token-budget.test.ts` are asserted unchanged.

## Design
- **Domain (pure)**: new `packages/domain/src/week/marks.ts` with `prefsMarks`, `PREFS_MARK_CODES`, `PrefsMarkCode`, `isHardMark`. `planner/check.ts`: extract `smallOkOver(prepared, sortedEaten)`, the cap loop that both `checkWeek` and `prefsMarks` use (no behaviour change; golden fingerprints unchanged). `planner/personal.ts`: export `foodHit` and `foodSmallOk`, or move them next to `hardHit` with a `PreparedEater` + `containsOfFood` signature. `week/index.ts` exports. Nothing changes in `eligible`, `generate`, `swap` or bounds.
- **API**: `server/weeks/service.ts` `viewOf` makes one `ownFoodPrefs` read, hoists the pool and alias, and adds `mine.marks`. `WeekBody.mine.marks`. `server/prefs/store.ts`: `ownAvoidPrefs` is removed, or kept as a pure projection of the loaded prefs if another caller needs it. **MCP**: none.
- **DB**: none (no migration, nothing stored).
- **UI**: `src/week/api.ts` `parseMarks`, strict like `parseFits`: an unknown code throws, never shown as "fits". `DayCard.tsx` gets `OwnMark` (hard notice) inside `Cell` and `Personal` when `eats`, the soft badge in `OwnBadges`, and `aria-describedby` on `SwapButton`. `screens/Semana.tsx` gets the summary notice. Reused: `Badge`, `NoticeBox`, `Notice`, `SwapSheet`, `AlertDialog` "Gerar de novo" (existing `screens.week.regenerate`, no second label). Loading, error and offline are unchanged: offline drops `swapHint` like `leftoverExpiredView`.
- **Copy** (`screens.week.marks.*`):
  - `sensitivity` "Já não encaixa nas tuas preferências: tem algo que marcaste em Alergias ou Intolerâncias."
  - `excluded` "Já não encaixa nas tuas preferências: tem um produto que nunca comes."
  - `blocked` "Já não encaixa nas tuas preferências: marcaste «Não é para mim»."
  - `smallOkCap` "Já não encaixa nas tuas preferências: passa o teu limite semanal de pratos com pequenas quantidades."
  - `swapHint` "Troca esta refeição."
  - `avoid` "Preferes evitar"
  - `summary` one "Uma das tuas refeições já não encaixa nas tuas preferências. Troca-a ou gera a semana de novo." / other "{n} das tuas refeições já não encaixam nas tuas preferências. Troca-as ou gera a semana de novo."
  - `private` "Só tu vês estas indicações."
  - `screens.prefs.replan`: "As semanas já planeadas não mudam sozinhas. Em Semana, as refeições que deixaram de encaixar ficam assinaladas só para ti: podes trocá-las ou gerar a semana de novo."

## Test plan
- **Property** (`week/marks.property.test.ts`, fast-check ≥ 200 runs, 030 arbitraries + `foodPrefsArb`):
  - M1 oracle vs `checkWeek` (AC3).
  - M2 scope: only keys the viewer eats or owns, never < `today`, never another member's individual or lunch-box key.
  - M3 a `generateWeek` output with the same eaters has no hard marks.
  - M4 isolation: changing the other eater, or recipes only on cells the viewer does not eat, leaves the marks deep-equal.
  - M5 monotone: adding a sensitivity, raising a level, excluding a food, a `pass` or lowering the cap never removes a hard-marked key.
  - M6 one code per key, priority order, closed codes.
  - M7 applying any `swapOptions` choice for the viewer on a hard-marked key unmarks it and adds no hard mark.
- **Unit**: lactose→milk via `matchedBy`. A leftover of a marked source is marked. A personal-meal item hitting an excluded food is marked. Cap 0 and `null` (default 2). A past-day hit is counted for the cap but not returned. An unresolved recipe gets no mark. `checkWeek` golden fingerprints are unchanged after the `smallOkOver` extraction.
- **Contract** (`weeks.marks.contract.test.ts`, pglite, synthetic H1 A/B + H2 C): AC4 shape and `{}`; AC5 swap and batch swap; the invalid own doc → 500; exactly one `food_prefs` SELECT per GET and the query budget; GET writes nothing. **Privacy**: twins (b) in both directions over allergy, excluded food, cap, avoid and `pass`; the shared-cell two-sided hit (c); a `§`-free check that B's body holds no A id, code or food; MCP capability keys, tool definitions and token budget unchanged; the `server/mcp/**` import boundary; log capture; C unchanged.
- **Component** (`semana-marks.test.tsx`): hard notice + icon + text per code; `swapHint` only when swappable and online; soft badge; no mark on cells the viewer does not eat; summary plural and absence with only soft marks; `aria-describedby`; `parseMarks` rejects unknown codes.
- **E2E** (Playwright, two contexts, `mobile-360`, axe light/dark): A generates a synthetic week. A sets "Prefiro evitar" in Eu and an allergy (028c UI when merged, else the ops route). A's Semana shows the summary, a hard mark and a soft badge. Keyboard to "Trocar" on the first hard mark, swap, and the mark and summary are gone. B's Semana shows no mark, no summary and none of the `marks.*` strings.

## Out of scope
Hoje and Compras marks (proposed follow-up, owner question 4) · MCP (035c carry, owner question 3) · auto-rewriting or auto-swapping stored weeks (ADR-110) · noting *which* allergen or tag matched · marks for `noLeftovers`, `excess`, `ruleMax` or plan fit (033d covers fit) · storing a prefs snapshot to tell drift from state · past weeks.

## Risks / notes
- The mark reflects the state **now**, not a diff. A soft `avoid` badge can show on a freshly generated week, since avoids are only ranked down. Hard marks cannot (M3), so they always mean that prefs or a recipe changed.
- Excluded foods match linked ingredients only (028 risk). The copy never says a dish is safe, and unmarked does not mean checked.
- Using the warning tone for an allergen mark is a safety fact about the plan, not a judgement of the food (the expired-leftovers precedent, DR-57). Never danger, never red.
- An invalid own prefs doc now fails the week view for viewers without a plan too. Only validated writes reach the table, so this is fail-closed by design (ADR-110).
- `pass` aliasing needs no extra read. A household copy's row carries its `bankId` (copy → idea), and `resolveRefs` already loads the copies of the week's idea refs (idea → copy). So `blockedOf` covers both directions for every dish shown.

## Split
| part | scope | critical | ~lines | branch |
|---|---|---|---|---|
| 028i1 | Domain `prefsMarks` + `smallOkOver` extraction, `viewOf` single prefs read, `mine.marks`, property + contract + privacy tests (AC1–AC5, Privacy, Token budget) | yes | 500 | `feat/028i1-prefs-marks-api` |
| 028i2 | Semana hard notice, soft badge, summary, `aria-describedby`, `replan` copy, component + e2e (AC6–AC7, a11y) | no | 280 | `feat/028i2-prefs-marks-ui` |

## Proposed ADR
**ADR-123** (proposed, owner approval pending; recorded in `docs/decisions.md`). The prefs mark is computed on read, per viewer, from the viewer's own `food_prefs` only. It reuses `hardHit`, `checkWeek`'s cap loop and 030b's item check, and it lives under `WeekBody.mine.marks`. It is never stored or sent to MCP. There is one prefs read per week view, shared with 033d. Hard marks use the warning tone (precedent: 032d expired leftovers) and soft ones a neutral badge. *Alternatives*: storing marks in `PersonWeekDoc` at prefs-write time (needs a cross-week write path from the prefs route and goes stale on recipe edits); a prefs hash in the week to show only drift (new stored field, and soft avoids would still need the state view); a week-level flag only (no way to find the cell); the info tone (too weak for an allergen).

## Owner questions (defaults applied unless the owner objects)
1. Should the hard mark say which *kind* of pref it hits ("algo que marcaste em Alergias ou Intolerâncias", "um produto que nunca comes", "Não é para mim", the weekly limit), but never the specific allergen? It shows on your phone only. **Default: yes, kind only.**
2. "Prefiro evitar" shows as a quiet "Preferes evitar" badge on any dish you eat that has the tag, even in a freshly generated week, and never raises the summary notice. **Default: yes.** (Alternative: no soft marks.)
3. Claude does not see the marks in this item. When the `plan` MCP tool lands (035c), its week digest may carry only the caller's own marks, inside the token budget. **Default: carry to 035c, own-only.**
4. The mark appears in Semana only, not yet on Hoje. **Default: Semana now; a small follow-up adds the same mark to today's meals on Hoje.**
