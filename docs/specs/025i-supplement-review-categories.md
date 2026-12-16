---
id: 025i
slug: supplement-review-categories
milestone: M2
critical: false        # pure domain + public generic content; reads no stored data. The person's own sensitivities are a function argument (no cross-member path, no MCP). 025i2 (MCP) is critical.
deps: [025]            # SupplementSpec/Supplement, supplementKey (021 normaliseName), SENSITIVITIES
blocked_on: ""
---

# 025i — Supplement review categories: sourced content, matcher, allergen/intolerance conflict check

The whole item (content, domain, API field, Eu screen, MCP note) is about 1,050 changed lines, so it splits like 025: **025i** (this build: content file + pure domain + tests, ~580 lines, not critical), **025i1** (API `review` field + Eu → Suplementos notes + e2e, ~300, not critical: existing own-only route), **025i2** (MCP `log` create response gains category ids, ~120, **critical**: changes an MCP response about person health data). Designs for 025i1/025i2 are settled below; the caller records the split in `docs/backlog.md`. 025e reads 025i1's `review` field when it is built.

## Goal
ADR-039's owner refinement: beyond "não consta do plano", Prato may say that a supplement *type* generally needs professional review (iron, high-dose vitamins/minerals, stimulants, weight-loss, hormonal, herbals with interaction concerns), and flag when a supplement may contain something the person marked as an allergy or intolerance. Prato never judges the individual case, never says to start, stop or dose, and never blocks saving (safety 1, 4, 6). Content is generic, public and sourced (safety 9).

## Acceptance criteria
- [ ] AC1 Content. `content/supplements/review-categories.json` = `{ version, reviewedOn, sources: [{ id, publisher, title, url }], categories: [{ id, name, aliases, unless?, doseAbove?, sources, rationale }], ingredients: [{ id, aliases, unless?, contains, sources }], freeFrom: [{ phrase, removes }] }`. `name`/aliases are pt-PT (plus common EN product terms); `rationale` is English for reviewers, never shown. No brand names, no personal data, nothing from `data/`.
- [ ] AC2 Validation. `validateReviewContent(x: unknown)` is total → `Result<ReviewContent, 'invalid', ReviewIssueCode>` (codes `badShape`, `unknownKey`, `unknownValue`, `missingCategory`, `duplicate`, `unknownSource`, `badUrl`, `blank`, `tooLong`, `badText`, `outOfBounds`). Categories are exactly `REVIEW_CATEGORY_IDS` once each; every category and ingredient cites ≥ 1 known source; every source URL is `https:` with host in `SOURCE_HOSTS` (efsa.europa.eu, ema.europa.eu, dgav.pt, dgs.pt, sns.gov.pt, infarmed.pt, wada-ama.org, eur-lex.europa.eu, who.int); aliases 1–40 chars, `isPlainText`, non-empty `supplementKey`, unique within their entry; `contains`/`removes` ⊂ `SENSITIVITIES`, non-empty; `doseAbove` units ⊂ `mcg | mg | g | IU`, amount finite > 0. The committed file validates (content test).
- [ ] AC3 Name match. On `supplementKey(spec.name)` (accents, case, punctuation folded), an alias matches iff its key occurs as a whole-word phrase (`" " + nameKey + " "` contains `" " + aliasKey + " "`). An entry matches iff some alias matches and no `unless` phrase matches. Only `name` is read, never `notes`.
- [ ] AC4 Dose gate. A category with `doseAbove` matches only when `spec.dose` is present, its unit is comparable and the amount is strictly above the threshold: `g`/`mg`/`mcg` compare in mcg (×10⁶/×10³/×1) against a mass threshold; `IU` only against an IU threshold. No dose, `capsule`/`tablet`/`sachet`/`scoop`/`drop`/`ml`, or a missing IU threshold → no match (fail quiet: the note is advisory, and 025's "Não prescrito" note still shows). A category without `doseAbove` matches on name alone.
- [ ] AC5 Source gate. `reviewCategories(supplement, prepared)` → `ReviewCategoryId[]` in `REVIEW_CATEGORY_IDS` order; always `[]` unless `source === 'self'` (a dietitian or another health professional already reviewed it; safety 2).
- [ ] AC6 Conflicts. `sensitivityConflicts(spec, prepared, sensitivities: readonly { id: Sensitivity; level: SensitivityLevel }[])` → `{ sensitivity, level }[]` in `SENSITIVITIES` order, for every source. Contained set = union of matched ingredients' `contains` minus every matched `freeFrom.removes`. A person's sensitivity conflicts iff the set contains any of `matchedBy(id)` (ADR-042: `lactose` also matches `milk`; a `milk` allergy does not match lactose-only), except that `lactose` does not match via `milk` when a `freeFrom` phrase removed `lactose`. Empty `sensitivities` → `[]`.
- [ ] AC7 Combined. `supplementReview(s, prepared, sensitivities)` → `{ categories, conflicts }` (ids only, no text). `prepareReview(content)` normalises alias keys once; matching is O(aliases) per item.
- [ ] Privacy: outputs carry only closed ids (`ReviewCategoryId`, `Sensitivity`, `SensitivityLevel`); a "§" marker in `name`/`notes` never appears in any output or issue. No `personId` in types. Sensitivities are an argument; nothing reads storage.
- [ ] Safety: no export or output key names a recommendation, dose advice, score or severity (export-name test as in 025); a high dose is never described, only gated. Safety review of the content list is a merge gate (reviewer checks each alias, threshold and URL against its source).
- [ ] pt-PT copy / a11y: N/A in 025i (ids only); copy fixed for 025i1 below. Token budget: N/A in 025i; 025i2's set below.

## Design
- **Domain (pure)** `packages/domain/src/supplements/review.ts` (+ `index.ts` exports): `REVIEW_CATEGORY_IDS = ['iron', 'vitaminA', 'vitaminD', 'vitaminE', 'vitaminK', 'zinc', 'selenium', 'magnesium', 'stimulant', 'weightLoss', 'hormonal', 'herbalInteraction'] as const`, `SOURCE_HOSTS`, `REVIEW_ISSUE_CODES`, `validateReviewContent`, `prepareReview`, `reviewCategories`, `sensitivityConflicts`, `supplementReview`. Reuses `supplementKey`, `isPlainText`, `Result`/`Issue`, `SENSITIVITIES`. Move `matchedBy` from `planner/eligible.ts` to `src/sensitivities.ts` (planner imports it; no behaviour change).
- **Content** `content/supplements/review-categories.json` + `content/supplements/NOTICE.md` (Prato's own curation, MIT; sources listed; "a general list, not an assessment of anyone's case"; reviewed-on date). Initial list (safety review may trim or add):

Committed list after source verification on 2026-12-12 (the content file and `content/supplements/NOTICE.md` are authoritative; NOTICE.md records each URL, document, value as stated and the reasoning for IU thresholds):

| id | aliases (examples) | gate | sources |
|---|---|---|---|
| iron | ferro, iron, bisglicinato de ferro, sulfato ferroso, fumarato ferroso | any dose (no UL; safe level 40 mg/d) | EFSA UL overview v11 |
| vitaminA | vitamina a, retinol, vitamin a | > 3000 mcg or > 10000 IU | EFSA UL overview v11, EFSA vitamin A UL (2024) |
| vitaminD | vitamina d, vitamina d3, d3, colecalciferol, vitamin d | > 100 mcg or > 4000 IU | EFSA UL overview v11 (1 µg = 40 IU) |
| vitaminE | vitamina e, tocoferol, vitamin e | > 300 mg or > 329 IU (synthetic form, 0.91 mg/IU; the UL covers all stereoisomers) | EFSA UL overview v11, EFSA vitamin E UL (2024) |
| vitaminK | vitamina k, vitamina k2, k2, menaquinona, filoquinona | any dose (no UL; warfarin acts on the vitamin K cycle) | EFSA UL overview v11, EFSA vitamin K DRV (2017) |
| zinc | zinco, zinc | > 25 mg | EFSA UL overview v11 |
| selenium | selénio, selenium | > 255 mcg | EFSA UL overview v11 |
| magnesium | magnésio, magnesium | > 250 mg (supplemental Mg) | EFSA UL overview v11 |
| stimulant | cafeína, caffeine, pré-treino(s), pre-workout, guaraná | any; unless: sem cafeína, sem estimulantes, stim free, caffeine free, descafeinado | EFSA caffeine explainer (2015) |
| weightLoss | queimador(es) de gordura, fat burner(s), termogénico(s), emagrecer, emagrecimento, extrato de chá verde | any | EFSA green tea catechins (2018), EFSA caffeine explainer |
| hormonal | pró-hormona, prohormone, testosterona, booster de testosterona, dhea, sarm(s), ostarine, ostarina, enobosarm | any | WADA Prohibited List (S1) |
| herbalInteraction | hipericão, erva de são joão, hypericum, st john s wort, levedura de arroz vermelho, red yeast rice | any | EMA Hyperici herba monograph (Rev. 1, 2022), EFSA monacolins (2018) |

Cut to the sourced minimum: the first draft also listed sinefrina, laranja amarga, ioimbina/yohimbine (stimulant), garcinia and quitosano (weightLoss), tribulus and melatonina (hormonal), and ginkgo, ginseng, alcaçuz and ashwagandha (herbalInteraction). None of the opened sources states a review or interaction concern for them, so they were removed rather than kept on general knowledge; they can return when a source is added. The DGAV food supplements page describes the notification framework only and is no longer cited.

Ingredients (allergen hints, "pode conter"), one or more entries per EU 1169/2011 Annex II group, with pt-PT, plural, unspaced and common English spellings: gluten (glúten, trigo unless trigo sarraceno, gérmen de trigo, cevada, centeio, aveia, espelta, kamut, malte, levedura de cerveja); crustaceans (krill, crustáceos, camarão, lagosta, caranguejo; glucosamina, quitosano unless vegan); marisco → crustaceans + molluscs; eggs (ovo, ovos, membrana de ovo); fish (peixe, óleo de peixe, oleodepeixe, fish oil, óleo de fígado de bacalhau, colagénio marinho, common species; ómega 3 / ómega3 unless algas/algae/vegan); peanuts (amendoim); soy (soja, soya, lecitina de soja); milk + lactose (whey, soro de leite, proteína de soro, caseína, colostro, lactoferrina, lácteos; leite unless leite de coco/soja/amêndoa/aveia/arroz/vegetal; milk unless milk thistle); lactose (lactose); nuts (frutos de casca rija, amêndoa, avelã, caju, pistácio, macadâmia, noz-pecã, castanha do Brasil/Pará; noz/nozes unless noz-moscada); celery (aipo, salsão); mustard (mostarda); sesame (sésamo, tahini); sulphites (sulfitos, dióxido de enxofre, metabissulfito, bissulfito); lupin (tremoço); molluscs (moluscos, mexilhão, ostra, lula, polvo). freeFrom: sem lactose / lactose free / isento de lactose → lactose; sem glúten / gluten free / isento de glúten → gluten; sem soja / soy free → soy.

Source URLs for `sources[]` are listed in NOTICE.md. The WADA and EUR-Lex pages refuse automated readers; a person confirms those two in a browser before merge (merge gate).

### Decided for 025i1 (API + Eu screen; not critical; deps 025i, 025g)
- **Server** `server/supplements/review.ts`: loads the JSON once (esbuild-bundled, like `foods/catalog.ts`), `validateReviewContent` else throws `review_content_invalid` at first use. `toItem` adds `review: { categories, conflicts }` to every item in `GET/POST/PUT /api/me/supplements*`. Sensitivities come from `ownSensitivities(scope)` which returns `[]` until 028 stores them (028's spec wires the caller's own row; never the peer's). Logs never include category ids or conflicts. The content stays off the client bundle (entry budget, ADR-096).
- **Client**: `SupplementItem.review`; the parser accepts and drops unknown category ids (server content newer than the cached bundle). `supplements/ReviewNotes.tsx` renders on **active** rows in Eu → Suplementos only (not Hoje, not the editor), using `NoticeBox tone="info"` (icon + text + border, never red, safety 6, DR-15/17/18): conflicts first, then the category note.
- **Strings** (`screens.supplements.review.*`, exact): `category`: "Este tipo de suplemento deve ser revisto por um profissional de saúde, mesmo que te pareça adequado." · `type`: "Tipo: {list}" · `basis`: "Lista geral com base em fontes públicas (EFSA, EMA, WADA). Não avalia o teu caso." · `allergy`: "Pode conter {list}, que indicaste como alergia. Confirma no rótulo." · `intolerance`: "Pode conter {list}, que indicaste como intolerância. Confirma no rótulo." (`strict` and `smallOk`) · `savedWithNote`: "Suplemento guardado. Tem uma nota na lista." · `categories`: iron "Ferro", vitaminA "Vitamina A", vitaminD "Vitamina D", vitaminE "Vitamina E", vitaminK "Vitamina K", zinc "Zinco", selenium "Selénio", magnesium "Magnésio", stimulant "Estimulantes e pré-treinos", weightLoss "Queimadores de gordura e produtos para emagrecer", hormonal "Produtos hormonais e pró-hormonas", herbalInteraction "Plantas com possíveis interações". `{list}` uses `Intl.ListFormat('pt-PT', { type: 'conjunction' })`; sensitivity names reuse `screens.recipes.allergenLabels.*`. A test asserts each content `name` equals its `categories` label (no drift).
- **a11y**: notes are static text inside the row (not live regions); after a save whose returned item has a note, the existing status region says `savedWithNote` instead of `form.saved`. 360 px, 200 % text, axe clean.

### Decided for 025i2 (MCP; critical; deps 025i1, 025h)
- `log` with `create: true` adds `review: [categoryIds]` (omitted when empty) next to 025h's `note`; never conflicts until 028 (and then only the caller's own). No description change beyond appending "review lists general category ids, not an assessment." if it fits ADR-088's 280-token `log` budget; brief samples ≤ 800 tokens. Partner test: when B creates a name that A also has, the response carries only B's item and its ids; `docs/mcp-tools.md` updated.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs, `test/arbitraries/supplement-review.ts` with a synthetic mini content): V1 `validateReviewContent` total on any JSON, deterministic, never mutates deep-frozen input; single-fault injection gives that code + path. M1 match is invariant under case/accent/punctuation/whitespace changes of the name. M2 wrapping an alias in random filler words (no `unless` phrase) matches; appending an `unless` phrase un-matches. M3 `source ≠ 'self'` ⇒ `categories = []`; conflicts are independent of `source`. M4 dose gate: equal masses in g/mg/mcg give the same result; ≤ threshold or non-comparable unit ⇒ no match; > threshold ⇒ match. C1 conflicts ⊆ given sensitivities, `[]` when none; adding a sensitivity never removes a conflict; adding a `freeFrom` phrase never adds one. P1 "§" never in any output or issue. Outputs sorted and duplicate-free.
- **Example tests**: the lactose/milk table (lactose + whey → conflict; lactose + "whey sem lactose" → none; milk allergy + "whey sem lactose" → conflict; milk allergy + "lactose" → none); "Vitamina D3 + K2" (K always, D only above threshold); "Pré-treino sem cafeína" → no stimulant; "Ómega 3 de algas" → no fish; weekday frequency irrelevant; the committed file validates, every `REVIEW_CATEGORY_IDS` present, every URL host allowlisted; export-name safety test. Coverage of `review.ts` 100%.
- **Contract / E2E**: none in 025i. 025i1: contract test for `review` on GET/POST/PUT, peer 404 and twin-run byte-identity unchanged, log spy sees no category id; component tests for ReviewNotes (each note, list formatting, unknown id dropped, prescribed item without category note); e2e adds a self "Ferro" → note visible, axe clean. 025i2: MCP contract + budget samples + partner isolation.

## Out of scope
Drug–supplement interaction checks, dose advice or per-day totals across items, multi-ingredient label parsing, barcode/label OCR, the stimulant-on-late-training-day check (needs 039), storing sensitivities (028), the 025e summary questions (025e consumes 025i1's field), any blocking of a save.

## Risks / notes
- **False positives/negatives** are expected (names only, no labels). Notes say "pode conter" / "este tipo", always advisory; misses are acceptable because the base "não consta do plano" note remains.
- **Thresholds are per intake**, compared to daily reference levels (EFSA UL / safe level). A weekly high dose is flagged too; that is intended for self-chosen items only.
- **Conflicts are inert in production until 028** stores sensitivities; domain and UI are tested with synthetic sensitivities.
- Fixtures use synthetic names ("Suplemento A") plus generic category words. Never read `data/`.

## Decision record
ADR-098 in `docs/decisions.md`.
