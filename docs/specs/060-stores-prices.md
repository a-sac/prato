---
id: 060
slug: stores-prices
milestone: M6
critical: false # create-only household tables, no person data (precedent 041c, 042b; db-migrate: only drop/alter migrations are critical)
deps: [041]            # 041 catalog keys/units (`Product`, `productIndex`, server `indexOf`); 040 `ItemKey`, `GROCERY_BOUNDS`; 042 list items (`key`, `unit`, `qty`)
blocked_on: ""
---

# 060 — Stores, store products, price points and promotions

## Goal
Give the household a place to keep what things cost where they shop: their own stores (names typed by them), the products each store sells mapped to the 041 catalog, and dated price points with a source and a confidence, including short promotions. 060 also ships the pure price maths that later items build on: unit prices per kg/l/unit, the latest price with age decay, and a per-store estimate for a list as a **range**, never a falsely precise number (safety rule 5). It is app-first: prices can be added by hand with zero Claude use. Receipts (062) and the `prices` MCP tool (063) will write through the same server module; cheapest store, split and store-pack rounding (061) and the Compras totals and budget bar (064) read from it.
**Split** (≈ 2,650 changed lines): **060a** domain (≈ 550), **060b** DB + stores API (≈ 500), **060c** price API + shared record module (≈ 550), **060d** "Lojas" screen (≈ 450), **060e** store prices screen + add-price form (≈ 600). Order: 060a → 060b → 060c → 060d → 060e (060d may start after 060b).

## Acceptance criteria
- [ ] AC1 Unit price (060a). `unitPrice({ priceCents, packSize, unit, loose })` returns `{ cents, per: 'kg' | 'l' | 'unit' }`: g → `priceCents·1000/packSize` per kg, ml → per l, unit → per unit. A loose item ("vendido a peso") has `packSize` fixed at 1000 (g/ml) or 1 (unit), so its price is the shelf price per kg/l/unit. `compareUnitPrice(a, b)` returns −1/0/1 for the same `per` and `null` across dimensions (no density or weight-per-unit conversion is ever guessed, ADR-086).
- [ ] AC2 Effective price (060a). `effectivePrice(points, today)` picks the regular (non-promo) point with the latest `observedOn`; ties go to higher confidence, then lower id. Points dated after `today` or more than `PRICE_BOUNDS.maxAgeDays` (365) before it are ignored. It returns `{ point, ageDays, spread, confidence, freshness, promo }`:
  - `spread = min(0.5, SPREAD[level] + DRIFT·ageDays/30)` with `SPREAD = { high: 0.03, medium: 0.10, low: 0.20 }`, `DRIFT = 0.01`.
  - `confidence` is derived from the spread (≤ 0.06 high, ≤ 0.15 medium, else low), so a receipt price drifts to medium after ~3 months.
  - `freshness`: `fresh` ≤ 30 days, `aging` ≤ 90, `stale` beyond. `isStale(e)` = stale or confidence low (063 picks its rationed lookups from this).
  - `promo` is the newest promo point with `observedOn ≤ today ≤ promoUntil`, else null. An expired promo never becomes the regular price.
- [ ] AC3 Store estimate (060a). `estimateStore({ lines, storeProducts, points, today })` for one store, `lines: { key, unit, qty: number | null }[]` (042 items):
  - Candidates for a line are the store's live store products with the same `key` and `unit` and an effective price; the one with the lowest unit price (then lower spread, then id) is used. A valid promo replaces the regular unit price only when `ceil(qty/packSize) ≥ promoMinPacks`.
  - Line cost: `mid = unitPrice·qty`, `low = mid·(1−spread)`, `high = mid·(1+spread)`. A line with `qty: null` (manual item, 042 Q3) counts as one smallest pack and is counted in `assumed`.
  - Result: `{ low, mid, high, priced, missing: ItemKey[], assumed, promoLines, confidence }` in cents (unrounded). Lines with no candidate go to `missing` and add nothing: no price is ever borrowed from another store or invented (061 decides how to show gaps).
  - `confidence`: high if coverage ≥ 0.9 and `(high−low)/(2·mid)` ≤ 0.12; medium if coverage ≥ 0.6 and ≤ 0.30; else low.
  - It is linear in `qty` (040's `qty` is already pack-rounded); store-pack rounding is 061.
- [ ] AC4 Display (060a). `displayRange(low, high)` rounds outward (low down, high up) to 10 cents under 10 €, 50 cents under 50 €, else 1 €; when both round to the same value it returns `{ approx }`. Totals are never shown to the cent above 10 €. `parseEuroCents(text)` accepts "1,89", "1.89", "1" and "0,5" (1–2 decimals, optional "€"), and rejects anything else and values outside the bounds.
- [ ] AC5 Validation (060a). `validatePricePoint(input, { today, previous })` is total and returns `Result` with issue codes `badPrice` (integer cents 1–100 000), `badPack` (g/ml 1–25 000 as `GROCERY_BOUNDS.packs.maxSize`; unit integer 1–100; loose packs fixed), `badUnitPrice` (> 1 500 000 cents per kg/l or > 100 000 per unit), `futureDate`, `tooOld` (> 730 days), `badPromo` (`promoUntil` within `observedOn`..`observedOn + 62`, `promoMinPacks` integer 1–10, both or neither), `badConfidence` (above the source cap). Source caps and defaults: `manual` high/high, `receipt` high/high, `claude` medium/medium, `web` medium/low. `priceJump(previous, next)` flags a unit price more than ×3 or under ÷3 of the current effective regular price.
- [ ] AC6 DB (060b). One create-only migration (next free number), three tables, all `household` in `TABLE_SCOPE`, none with a person column:
  - `store`: `id`, `household_id` FK cascade, `name` (1–40 chars), `name_key` (normalised, non-empty), `archived_at`, timestamps; unique `(household_id, name_key)` and `(id, household_id)`.
  - `store_product`: `id`, `household_id`, `store_id`, `item_key` (`^(food|name):`), `unit` in (g, ml, unit), `pack_size real > 0`, `loose boolean default false`, `label` (≤ 80 chars, null), `archived_at`, timestamps; FK `(store_id, household_id)` → `store(id, household_id)` cascade; unique `(store_id, item_key, unit, pack_size, loose)` and `(id, household_id)`.
  - `price_point`: `id`, `household_id`, `store_product_id`, `price_cents integer` (1–100 000), `observed_on date`, `source` in (manual, receipt, claude, web), `confidence` in (high, medium, low), `promo_until date null`, `promo_min_packs smallint null` (both or neither, `promo_until >= observed_on`), `created_at`; FK `(store_product_id, household_id)` → `store_product(id, household_id)` cascade; index `(store_product_id, observed_on desc)`.
  The composite FKs make a cross-household link structurally impossible. Money is integer euro cents (EUR only).
- [ ] AC7 Stores API (060b), session required, through `sdb.shared`, same mutation guard and rate limit as `/api/products`, `no-store`:
  - `GET /api/stores` → `{ stores: [{ id, name }] }`, live only, sorted by pt-PT collation.
  - `POST /api/stores { name }` → 201 `{ store, created: true }`; an existing name (normalised) → 200 `created: false`; an archived one is restored with its products and prices. Over 20 live stores → 409 `STORE_LIMIT`.
  - `PATCH /api/stores/:id { name }` → 200; a clash with a live store → 409 `STORE_NAME_TAKEN`, with an archived one → 409 `STORE_NAME_ARCHIVED` (POST the name to restore it); unknown or another household's id → 404 `STORE_NOT_FOUND`.
  - `DELETE /api/stores/:id` archives (prices kept) → 204; unknown → 404.
  - `DELETE /api/stores/:id/products/:spId` archives a store product → 204 (unknown → 404).
- [ ] AC8 Prices API (060c). `server/prices/record.ts` `recordPrices(sdb, { source, today, points })` is the one write path (app now, 062 receipts and 063 MCP later): it resolves or creates the store product, validates with AC5 against the server's 041 index and the current effective price, and inserts in one transaction (≤ 100 points per call, all-or-nothing).
  - `POST /api/prices { storeId, key, packSize, loose?, label?, priceCents, observedOn?, promoUntil?, promoMinPacks?, confirm? }` records one `manual`/high point (`observedOn` defaults to today; `unit` comes from the catalog product). 201 `{ storeProductId, summary }`; a jump without `confirm: true` → 409 `PRICE_JUMP { previous: summary }`; unknown key → 404 `PRODUCT_NOT_FOUND`; unknown store → 404 `STORE_NOT_FOUND`; over 3 000 live store products → 409 `STORE_PRODUCT_LIMIT`; bad body → 400 `INVALID_BODY` with issues.
  - `GET /api/stores/:id/prices` → `{ store, products: [{ storeProductId, key, name, label, unit, packSize, loose, price: Summary | null }] }`, `Summary = { pointId, priceCents, unitPrice, observedOn, source, confidence, freshness, promo: { priceCents, until, minPacks } | null }` (decay computed by AC2 with the server clock).
  - `DELETE /api/prices/:id` deletes a mistaken point → 204 always (unknown and other households' ids look the same, rows untouched).
- [ ] Privacy (060b/c): no table, request or response has a person id, member name, meal, recipe or plan data; who entered a price is not stored. Household A gets 404 (or 204 with no effect on DELETE /prices) for every B store, store product and price id, and never sees B's rows in any list. Both members of one household see and edit the same rows (like 041).
- [ ] AC9 "Lojas" (060d). `/compras/lojas`, linked from Compras next to "Itens recorrentes": list of stores, add field, inline rename, "Arquivar" with persistent focused "Desfazer" (ADR-081). States: loading skeleton, empty, error with retry, offline (controls disabled with notice). No logos, no seeded store names.
- [ ] AC10 Store prices (060e). `/compras/lojas/$id` lists the store's products (name, pack, price, unit price, "Visto há…", source, confidence word, promo until) and an "Adicionar preço" form: product (041 `QuickAdd`), price (`inputmode="decimal"`, AC4 parsing), pack size in the product's unit or "Vendido a peso", optional promo end date and minimum packs. A 409 `PRICE_JUMP` shows the previous price and a "Confirmar" button. Each price has "Apagar preço" with "Desfazer" (re-POST with `confirm`). Prices are facts, shown to the cent; any estimate (061/064) is a range.
- [ ] pt-PT copy (060d/e), keys `screens.shopping.stores.*`: "Lojas", "Onde costumam fazer compras. Os preços ficam guardados por loja.", "Ainda não há lojas", "Adicionem uma loja para começar a guardar preços.", "Nome da loja", "Adicionar loja", "Mudar o nome", "Guardar", "Cancelar", "Arquivar {name}", "{name} foi arquivada.", "Desfazer", "Já existe uma loja com esse nome.", "Podem ter até 20 lojas.", "O nome pode ter até 40 caracteres.", "Preços em {store}", "Adicionar preço", "Produto", "Preço (€)", "Tamanho da embalagem ({unit})", "Vendido a peso", "Em promoção até", "Só a partir de {n} embalagens", "Guardar preço", "{price} · {unitPrice}/kg" (/l, /un.), "Visto hoje", "Visto há {n} dias", "Preço antigo", "Inserido à mão", "Talão", "Claude", "Pesquisa na web", "Confiança alta/média/baixa", "Promoção até {date}", "Este preço é muito diferente do último ({price}). Está certo?", "Confirmar", "Apagar preço", "Preço apagado.", "Indica um preço entre 0,01 € e 1000 €.", "A data não pode ser no futuro.", "A promoção pode durar até 62 dias.", "Não foi possível carregar as lojas.", "Tentar outra vez", "Precisas de ligação para alterar lojas e preços." Errors look like errors (icon + text, never colour alone, never red for food).
- [ ] a11y: native labelled inputs and `<select>`, ≥ 44 px targets, keyboard and screen-reader use, focus moves to "Desfazer" after archive/delete, works at 360 px, axe clean light and dark; new routes are lazy chunks (entry chunk +≤ 1 kB, ADR-096).
- [ ] Token budget: N/A, no MCP change (063 adds `prices`).

## Design
- **Domain (060a)**: `packages/domain/src/prices/` — `types.ts` (`Store`, `StoreProduct`, `PricePoint`, `PriceSource`, `ConfidenceLevel`, `EstimateLine`, `StoreEstimate`), `unit-price.ts` (`unitPrice`, `compareUnitPrice`), `effective.ts` (`effectivePrice`, `isStale`, `SPREAD`, `DRIFT`), `estimate.ts` (`estimateStore`), `display.ts` (`displayRange`, `parseEuroCents`), `validate.ts` (`validatePricePoint`, `priceJump`, `SOURCE_CAPS`), `bounds.ts` (`PRICE_BOUNDS`), exported from `index.ts`. Reuses `normaliseName`, `daysBetween`, `Result`, `ItemKey`, `IngredientUnit`, `GROCERY_BOUNDS`. `today` is always injected; no IO.
- **DB (060b)**: `schema.ts` tables + generated migration (create-only lint green), `TABLE_SCOPE` entries, not in `SHARED_EXCLUDED`.
- **API**: `server/routes/stores.ts` (060b, `/api/stores`), `server/prices/record.ts` + `server/routes/prices.ts` (060c, `/api/prices`, store prices GET on the stores router), mounted in `server/app.ts` with `today` from the household clock. The product index comes from `server/products/usage.ts` `indexOf`.
- **UI**: `apps/app/src/shopping/stores-api.ts`, `stores-query.ts`, `screens/Lojas.tsx` (060d), `screens/LojaPrecos.tsx` (060e), routes in `router.tsx`, link in `screens/Compras.tsx`, strings in `i18n/pt-PT.ts`, euro formatting via `Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' })`.

## Test plan
- **Property tests** (060a, fast-check, fixed seed, ≥ 200 runs):
  - Unit price: scaling price and pack by k leaves it unchanged; strictly increasing in price, decreasing in pack size; `compareUnitPrice` antisymmetric and transitive, `null` across dimensions.
  - `effectivePrice`: invariant under permutation of points; adding an older or a promo point never changes the regular choice; future and > 365-day points ignored; `spread` non-decreasing in age and in lower confidence, always in [0.03, 0.5].
  - `estimateStore`: `0 ≤ low ≤ mid ≤ high`; adding a line or raising a `qty` never lowers `low`, `mid` or `high`; permuting lines changes nothing; other stores' and archived products never count; `priced + missing.length` = lines with qty ≠ 0; an expired promo equals no promo; a valid promo never raises `mid`; older prices never narrow the range.
  - `displayRange` contains `[low, high]` and uses the AC4 step; `parseEuroCents` round-trips with the pt-PT formatter on valid cents.
  - `validatePricePoint` is total on arbitrary input; never accepts confidence above the source cap; `priceJump` symmetric under swapping ×k and ÷k.
- **Contract tests** (060b/c): every route's success shape and error code; POST store idempotent incl. restore; rename clash; limits (20 stores, 3 000 store products); `PRICE_JUMP` then `confirm`; `recordPrices` all-or-nothing on one bad point; decay with an injected clock; A/B household matrix on every route with a DB snapshot diff (B's rows unchanged by A's DELETEs), both members of one household see the same rows, no person ids in any body; composite FK rejects a cross-household `store_product`/`price_point` via trusted SQL; household delete cascades; migration test green.
- **Component tests** (060d/e): add/rename/archive/undo; offline disables controls; price parsing errors; jump confirm; promo fields validated.
- **E2E** (060e, synthetic users A/B): A adds "Loja Um" and "Loja Dois", adds a manual price for a catalog product at "Loja Um"; B signs in and sees it; A enters a ×10 typo and sees the confirm; keyboard only, 360 px, axe.

## Out of scope
Cheapest store, split suggestion and store-pack rounding (061); receipts (062); `prices` MCP tool and web lookups (063); Compras totals and budget bar (064); scraping supermarket sites, logos and seeded store names (ADR-008); currencies other than EUR; price history charts; who recorded a price; hard-deleting stores (066 covers household data deletion).

## Risks / notes
- The decay constants and the ×3 jump threshold are guesses; 061/064 can tune them with real use.
- Unbounded but slow growth of `price_point` (~5 k rows a year); reads take the latest points per store product, pruning can come later.
- 062 may need to group points by receipt (undo an import): an expand-only nullable column then.

## Decision record
ADR-111 in `docs/decisions.md`.
