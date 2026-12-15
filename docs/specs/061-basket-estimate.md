---
id: 061
slug: basket-estimate
milestone: M6
critical: false        # pure domain, no IO, no auth, no migration; inputs and outputs are household-level (item keys, store ids, cents), no person/meal/plan field; price maths, not nutrition maths
deps: [060]            # 060a `prices/` (effectivePrice, spreadFor, unitPrice, loosePackSize, estimateStore, displayRange, isStale, PRICE_BOUNDS); 040 `PackCount`, `GROCERY_BOUNDS`; 042 list items (`id`, `key`, `unit`, `qty`)
blocked_on: ""
---

# 061 — Domain: basket estimate per store, cheapest store, split suggestion, store-pack rounding

## Goal
Answer "where is this week's list cheapest, and is it worth going to two shops?" honestly. 060a prices one list at one store, linearly, and leaves the gaps open. 061 rounds each line to the packs that store actually sells, compares stores on the same items using ranges, and suggests a two-shop split only when the saving is real. A store is "cheapest" only when its range is clearly below the others; otherwise the stores are "similar". Missing prices are reported, never filled in. All of it is pure and deterministic, so 064 (Compras totals, split UI) and 063 (`prices` digest) can use it with zero Claude tokens.
**Split** (≈ 950 changed lines): **061a** store-pack cover + pack-aware `estimateStore` (≈ 450); **061b** `compareBasket`: verdict + split (≈ 500). 061b depends on 061a.

## Acceptance criteria
- [ ] AC1 Line identity (061a). `EstimateLine` gains `id: string` (042 item id). `estimateStore` handles lines in canonical order `(key, unit, id)`, so totals are bit-identical under any permutation of lines or products. `missing` is sorted by `(key, id)`.
- [ ] AC2 Cover (061a, `coverLine(qty, candidates)`). The candidates are the store's live products with the same `key` and `unit` that have an effective price. The function returns the **cheapest cover** of `qty`: `{ picks: { storeProductId, size, count, promo }[], buy, surplus, cents, low, high }` with `buy ≥ qty`, built from these options:
  - **Packs (regular price)**: any mix of integer-size candidates. Keep the cheapest product per size (then lower spread, then id), and at most `GROCERY_BOUNDS.packs.max` sizes by unit price. The DP runs in units of the sizes' gcd up to `nU + largestU − 1` states, with cost (integer cents) first and then the number of packs. Above `PRICE_BOUNDS.coverExactMax` (1 000) states it falls back to the single-size options.
  - **Single size**: `ceil(qty/size)` packs of one candidate. This also covers non-integer g/ml sizes.
  - **Promo**: a candidate whose running promo has a lower unit price gets `k = max(ceil(qty/size), promoMinPacks)` packs at the promo price. A loose promo applies only when `ceil(qty/loosePack) ≥ promoMinPacks`.
  - **Loose**: `qty` at the loose unit price (rounded up to a whole unit for `unit`), so `surplus = 0` except for that rounding.
  - Choice order: lowest `cents`, then lowest `surplus`, then fewest packs, then the lexicographically smallest picks. Given 600 g, `500 g @ 150` and `1 kg @ 250` → 1 × 1 kg (250 < 300). Given 450 g, `500 g @ 150` and loose `@ 400/kg` → 1 × 500 g (150 < 180). Given 1 500 g, `500 g @ 100` and `1 kg @ 190` → 1 kg + 500 g (290 < 300).
  - Range: `low = Σ pickCents·(1 − spread)` and `high = Σ pickCents·(1 + spread)`, using each pick's own 060 `spreadFor`.
- [ ] AC3 Pack-aware estimate (061a). `estimateStore` prices each line with `coverLine` instead of 060's linear `unitPrice·qty` (this amends 060 AC3). A `qty: null` line still counts as one smallest pack, flagged in `assumed`. `StoreEstimate` gains `lines: PricedLine[]` (sorted by id): `{ id, key, unit, qty, buy, surplus, picks, low, mid, high, promo, assumed, stale }`, where `stale` is 060 `isStale` of any pick (063 rations lookups with it). The totals and `confidence` (060 rule) are sums over `lines`.
- [ ] AC4 Comparison (061b, `compareBasket({ lines, stores: { id, storeProducts, points }[], today })`). It returns `{ stores: { id, estimate, coverage, eligible }[] (sorted by id), compared: { ids: string[], notCompared: string[] }, verdict, split }`:
  - `coverage = priced / (priced + missing.length)`. A store is `eligible` when `coverage ≥ PRICE_BOUNDS.compare.minCoverage` (0.8).
  - The **common basket** is the lines that every eligible store has priced and that are not `assumed` (a null quantity means a different "one pack" per store). `notCompared` holds the other line ids.
  - Each eligible store's common totals `{ low, mid, high }` are sums of its own `PricedLine`s over the common basket. Nothing is borrowed across stores.
  - `verdict` is one of:
    - `{ kind: 'unknown', reason }`: reason `noPrices` with 0 eligible stores, `oneStore` with exactly 1, `lowCoverage` when the common basket has fewer than `minCommonShare` (0.6) of the lines with `qty > 0` or `null`.
    - `{ kind: 'cheapest', storeId, saving: { low, mid, high } }`, versus the runner-up.
    - `{ kind: 'similar', storeIds }`, sorted by common mid then id.
  - **Clearly lower**: `best` is the eligible store with the lowest common mid (then id). `best` is clearly lower than `T` iff `best.high < T.low` and `T.mid − best.mid ≥ max(clearAbsCents 100, clearRel 0.03 · T.mid)`. The leaders are `best` plus every `T` it is not clearly lower than. One leader gives `cheapest`; more than one gives `similar(leaders)`.
- [ ] AC5 Split (061b). When the verdict is not `unknown`, the primary is `best`. For each other eligible store `T`:
  - `moved` = common-basket lines with `P.low > T.high` for that line (clearly cheaper at T).
  - `saving = Σ moved (P.low − T.high, P.mid − T.mid, P.high − T.low)`.
  - `fills` = lines missing at P and priced at T. They are reported, never counted as saving.
  - A split is suggested iff `moved` is non-empty and `saving.low ≥ max(split.minSavingCents 300, split.minSavingShare 0.05 · P.estimate.mid)`.
  - The secondary is the store with the highest `saving.low`, then `saving.mid`, then id.
  - `split` is `{ primary, secondary, moved: string[], fills: string[], saving } | null`. The type allows two stores only.
- [ ] AC6 Uncertainty (safety 5). Every total, saving and line cost is a `{ low, mid, high }` in unrounded cents, and callers show it with 060 `displayRange`. No output claims a single exact total. `confidence` and `assumed` travel with each store estimate.
- [ ] AC7 Bounds and totality (061a/b). Up to 20 stores × 300 lines × 4 candidates, `compareBasket` uses < 150 ms of CPU time (best of five warm runs; x2.5 under v8 coverage, which CI runs; first cold call < 600 ms, same scaling), asserted by the perf test with adversarial gcd-1 sizes (ADR-116 point 6). Non-finite or non-positive `qty` lines are skipped as in 060. Inputs are never mutated.
- [ ] Privacy: input and output types contain only line ids, item keys, store ids, units, quantities and cents: no person, member, meal, recipe, plan or date field (property test on output keys against an allowlist). Household scoping of the inputs stays with the server reader that 064 adds.
- [ ] pt-PT copy / a11y: N/A. No UI and no strings (064 renders "≈ 42–46 €", "Parecidos", "Dividir compras").
- [ ] Token budget: N/A. No MCP change. Shapes are compact so 063's brief digest can reuse them.

## Design
- **Domain (061a)**, `packages/domain/src/prices/`:
  - `cover.ts` (new): `coverLine`, `CoverCandidate`, `Cover`, `PackPick`.
  - `estimate.ts`: uses `coverLine`, canonical order, `lines`.
  - `types.ts`: `EstimateLine.id`, `PricedLine`, `StoreEstimate.lines`.
  - `bounds.ts`: `coverExactMax`.
  - The DP mirrors 040's `choosePacks` structure (gcd units, `Int32Array`, bounded states) but minimises (cents, packs). `choosePacks` is not changed, because 040's least-surplus rule still drives the list's generic packs.
- **Domain (061b)**:
  - `prices/compare.ts` (new): `compareBasket`, `commonTotals`, `clearlyLower`, `suggestSplit`.
  - Types `BasketComparison`, `Verdict`, `Split`, `Money3 = { low, mid, high }`.
  - `PRICE_BOUNDS.compare = { minCoverage: 0.8, minCommonShare: 0.6, clearAbsCents: 100, clearRel: 0.03 }` and `PRICE_BOUNDS.split = { minSavingCents: 300, minSavingShare: 0.05 }`.
  - Exported from `prices/index.ts`.
  - The only clock is the injected `today`. No randomness.
- **API / MCP**: none. 064 adds the server reader (live list items + stores + points via `sdb.shared`) and the route. 063 adds the digest.
- **DB / UI**: none.

## Test plan
- **Property tests** (fast-check, fixed seed, ≥ 200 runs; extend `prices.property.test.ts` or add `cover.property.test.ts` and `compare.property.test.ts`):
  - **Cover**:
    - `buy ≥ qty` always.
    - Optimality: `cents` equals an exhaustive oracle over pack counts (small sizes) and is ≤ 040's `choosePacks` cover priced at the same store.
    - Minimal waste: a regular-only cover has `surplus <` its smallest picked size, so no pack can be removed. A promo cover has `count = max(ceil(qty/size), minPacks)`.
    - Equal-cost covers resolve to the least surplus.
    - `cents` is non-decreasing in `qty`, including across the `coverExactMax` fallback.
    - Scaling every price by k scales `cents`, `low` and `high` by k with the same picks.
    - Adding a candidate never raises `cents`.
    - Invariant under candidate permutation.
  - **Estimate**:
    - `0 ≤ low ≤ mid ≤ high`.
    - Permuting lines or products gives identical output (`toEqual`, not `toBeCloseTo`).
    - Adding a line or raising a `qty` never lowers `mid`. `low` and `high` are also monotone when each line has a single candidate.
    - `priced + missing.length` = lines with `qty ≠ 0`.
    - Other stores' and archived products never count.
    - Loose-only products reproduce 060's linear totals.
  - **Compare**:
    - Store order and line order do not change the result.
    - If `cheapest` names S, then for every other eligible T, `S.high < T.low` and the AC4 gap holds.
    - Identical prices at all stores give `similar` and `split: null`.
    - Scaling all of S's prices by k < 1 never turns S from cheapest into not cheapest.
    - Raising a store's price never makes it newly cheapest.
    - Each store's `estimate` equals `estimateStore` run on that store alone (no borrowing).
    - Adding a price at store X changes no other store's estimate.
    - Missing and assumed lines never enter the common basket, `moved` or `saving`.
  - **Split**:
    - Non-null implies `saving.low ≥` the threshold and every moved line is clearly cheaper.
    - Raising the thresholds never creates a split.
    - Lowering the secondary's prices never removes a split.
    - Never more than two stores.
    - No split with fewer than 2 eligible stores.
  - **Privacy**: recursive output keys ⊆ allowlist.
- **Example tests**: the three AC2 examples, plus a cheapest/similar/unknown example for each reason.
- **Split example**: a list of about 40 lines that is ~6 € cheaper split, against one that is 1 € cheaper (no split).
- **Perf test**: AC7.
- **Contract / E2E**: none. Domain only; 064 owns them.

## Out of scope
Server reader, routes and UI (064). `prices` MCP digest and stale-item lookup ranking (063). Receipts (062). Weekly budget (064). Splits across three or more stores. Travel cost or distance. Per-store aisle order. Converting units across products (ADR-111 Q3). Changing 040's generic pack rule or the list's stored `qty`.

## Risks / notes
- `qty` is the list's stored `buy` (040 rounding to generic packs; ADR-091 stores only `buy`, never `need`). Store rounding is applied on top, so it can buy more than `need` but never less. Exposing `need` would be a privacy change, not a domain change.
- A cover can buy more than `qty` when a bigger pack or a promo minimum is cheaper in total. It is still cheaper, and the surplus is reported for 064 to show.
- The thresholds (0.8, 0.6, 1 € / 3 %, 3 € / 5 %) are guesses that 064 can tune with real use. They are constants, not user settings.
- `low`/`high` add per-line worst cases, so they are wide on purpose. That makes "cheapest" conservative, which is safe (safety 5).

## Decision record
ADR-116 in `docs/decisions.md`.
