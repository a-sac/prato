---
id: 041
slug: product-catalog
milestone: M4
critical: false        # household-shared logistics only (product names, aisles, purchase counts, recurring items): no person_id, no diet data, no auth/OAuth, no MCP, no nutrition math (amounts to buy, not intake). The migration is create-only (one new household-scoped table) and alters or drops nothing. Scoping reuses `sdb.shared`, as recipes do
deps: [040]            # 040a item keys, AISLES, Demand, ShoppingList; 040c grocery.json (buy units, packs, buyAs)
blocked_on: ""
---

# 041 — Product catalog, quick-add and recurring items

## Goal
Make it very fast to add anything to the household list, food or not (ADR-041). There is one product catalog: buyable foods (040c), a generic reference list of non-food and pantry extras, and the household's own products. Suggestions are ranked by how often the household buys each item. Recurring items ("leite todas as semanas") turn into 040 `Demand`s, so the list includes them automatically. 041 delivers the catalog, the API, a reusable `QuickAdd` component and the "Itens recorrentes" screen. The list itself (storage, check-off, merging manual items) stays in **042**, MCP in **043** and pantry in **045**. **Split** (≈ 2,100 changed lines): **041a** domain, **041b** reference content, **041c** DB + API, **041d** `QuickAdd`, **041e** recurring screen. Build order: 041a → (041b ∥ 041c) → 041d → 041e.

## Acceptance criteria
- [ ] AC1 Products (041a). `Product = { key: ItemKey, name, aliases, aisle: Aisle, unit: IngredientUnit, packs?, source: 'food' | 'reference' | 'custom' }`. Keys are exactly 040's keys:
  - Foods are `food:<id>`, built from `GroceryFoods` entries **without** `buyAs`, with the catalog name, aliases, `buyUnit` (falling back to `basis`), aisle and packs.
  - Reference and custom products are `name:<normaliseName(name)>`, counted in `unit`.
  - 041 changes none of 040's keys, aisles or buy units.
- [ ] AC2 Index (041a). `productIndex({ catalog, foods, reference, household })` merges the sources. When a key appears twice, food beats reference and reference beats custom; the household row then contributes only its usage and recurring fields. Archived custom rows are left out. Names and aliases are indexed with 021's `buildNameIndex`/`uniqueHit` (id = key).
- [ ] AC3 Resolve (041a). `resolveProduct(index, text)` works on the trimmed text, which must be 1–60 chars with a non-empty normalised form:
  - If the text is a unique name or alias hit, it returns `{ existing: product }`.
  - Else, if `name:<normalised>` is already a key, it returns that product.
  - Else it returns `{ new: { key, name: trimmed text, aisle: guessAisle(index, text) } }`.
  - "Arroz cozido" resolves to `food:arroz-cru`, as 040's `itemKeyOf` does with `buyAs`.
  - `guessAisle` is the aisle of the first `suggestProducts` hit, else `other`.
- [ ] AC4 Usage (041a). `ProductUsage = { freq ≥ 0, lastWeek: IsoDate | null }` (`lastWeek` is a Monday).
  - `bumpUsage(u, today)` adds a purchase. If `weekStart(today)` equals `lastWeek`, it changes nothing, so a product counts at most once a week. If that week is earlier than `lastWeek`, it also changes nothing (clock skew). Otherwise `freq = freq·0.9^Δweeks + 1` and `lastWeek` moves to this week.
  - `usageScore(u, today) = freq·0.9^weeksSince(lastWeek)`, which is 0 when `lastWeek` is null.
  - `today` is always injected.
- [ ] AC5 Suggest (041a). `suggestProducts(index, query, today, { limit = 8, exclude })` returns nothing for queries under `SUGGEST_MIN_CHARS`.
  - Matching uses 026h's tiers: exact, name prefix, then word prefix of the name or an alias.
  - Order: exact match first, then `usageScore` descending, then tier, then normalised name, then key. So "le" puts a weekly "Leite meio-gordo" before "Lentilhas".
  - `frequentProducts(index, today, { limit = 6, exclude })` returns the products with score > 0, best first.
  - Excluded keys never appear in either result.
- [ ] AC6 Recurring (041a). `Recurring = { everyWeeks: 1 | 2 | 4, qty, from: IsoDate (Monday) }`.
  - `recurringDue(r, weekStart)` is true iff the week is on or after `from` and the number of weeks since `from` is a multiple of `everyWeeks`.
  - `recurringDemand(index, weekStart): Demand[]` emits `{ foodId, unit, qty }` for food keys and `{ name, unit: 'unit', qty }` for name keys. It covers due, non-archived products only, sorted by key.
  - `qty` is in the product's unit. For `unit` it is an integer from 1 to 50. For g/ml it is between 1 and 25 000, on 031's kitchen grid.
- [ ] AC7 Aisles for name items (041a). 040 puts `name:` items in `other`. `withProductAisles(list, index)` sets the aisle and display name of `name:` lines, `toCheck` and `atHome` entries that are in the index, then re-sorts them in 040a's order. It is additive: it uses 040a's line comparator, exported if needed, and changes nothing else.
- [ ] AC8 Reference content (041b). `content/products/reference.json` holds about 70 generic entries `{ name, aliases?, aisle }`:
  - `household`: detergentes, papel higiénico, sacos do lixo, película, alumínio…
  - `personalCare`: gel de banho, champô, pasta de dentes…
  - `drinks` and `dryGoods` extras that are not in the food catalog: café, chá, sal, especiarias…
  `validateProductContent(content: unknown, catalog)` is total and returns `{ ok, errors: FoodIssue[] }` with these codes: `badShape`, `badName` (outside 1–60 chars or an empty normalised form), `badAisle`, `duplicateKey`, `nameClash` (a name or alias equals a food catalog name or alias, or another entry's), and `tooManyAliases` (more than 5). The completeness test is green. No data from `data/` is used, and there are no brands or prices.
- [ ] AC9 API (041c). Everything goes through `sdb.shared` on the new `household_product` table, and every route requires a session.
  - `GET /api/products` returns `{ products: [{ key, custom: { name, aisle } | null, usage: { freq, lastWeek }, recurring | null }] }` with non-archived rows only, at most `customMax` (500) + the size of the reference and food lists.
  - `POST /api/products` takes `{ name }`. The server resolves it with AC3 against its own index. An existing product returns 200 `{ product, created: false }`. A new name creates a custom row (or un-archives one with the same key, keeping its usage and recurring fields) and returns 201. Over 500 live custom products returns 409 `PRODUCT_LIMIT`.
  - `PATCH /api/products/:key` takes `{ aisle?, recurring?: { everyWeeks, qty } | null }`, with `:key` URL-encoded.
    - `aisle` applies to custom products only. On any other product it returns 400 `PRODUCT_NOT_CUSTOM`.
    - `recurring` upserts the row. `from` is set by the server to `weekStart(today)` whenever `everyWeeks` changes or recurring is turned on.
    - An unknown key returns 404 `PRODUCT_NOT_FOUND`, and a bad body returns 400 `INVALID_BODY` with issues.
  - `DELETE /api/products/:key` archives a custom product (`404` otherwise). A later POST with the same name restores it. The UI for this comes in 042. If an archived custom's key later becomes a food or reference key, the reference product wins identity and aisle and the row stays as the household's usage/recurring overlay (listed once, PATCH recurring works, never a 500).
  - `recordBought(sdb, keys, today)` (in `server/products/usage.ts`, called by 042 on check-off) applies `bumpUsage` for each known key in one transaction and ignores unknown keys.
- [ ] Privacy (041c): the table has `household_id` and no `person_id`, and it is registered as `household` in `TABLE_SCOPE`. Both members can read and write it, like recipes. A member of household A gets 404 or an empty list for B's products on every route. No response contains a member id or name, a meal, a recipe or plan data. Usage counts come only from check-offs on the shared list, which both members already see (ADR-020). Contract tests cover A/B households and both members of one household.
- [ ] AC10 QuickAdd (041d). `apps/app/src/shopping/QuickAdd.tsx` takes `{ label, exclude, onAdd(product) }`.
  - It reuses 026h's `FoodCombobox`, with additive props `listLabel` and `onPick(id)` (picking adds instead of filling the text).
  - The options are the AC5 suggestions, plus a last option "Adicionar «X»" when there is no exact match.
  - The "Adicionar" button resolves the typed text the same way.
  - A new product is POSTed first. Offline, it shows an error notice and keeps the text.
  - Below the field are up to 6 "Compras habituais" chips (`frequentProducts`), each one tap.
  - The index is a lazy chunk (`shopping/product-index.ts`, the only module that imports `content/products/` and `grocery.json`), merged with the `GET /api/products` query. Budgets: chunk ≤ 14 kB gzip, entry chunk +≤ 1 kB for the loader (+≤ 2 kB with the 041e route, ADR-096). Until it loads, the field adds the typed text through the server's POST.
- [ ] AC11 Recurring screen (041e). `/compras/recorrentes` is linked from the Compras placeholder ("Itens recorrentes").
  - It shows a `QuickAdd` (labelled "Adicionar item recorrente", excluding products already recurring) that adds weekly with a default qty: the smallest pack, else 1 for units or 500 for g/ml.
  - Each row has the name, the aisle, a frequency select, and a qty stepper (−/+ on the kitchen grid with `nextKitchenAmount`, display via `formatQty`).
  - "Deixar de repetir" removes the row with persistent inline "Desfazer" (ADR-081).
  - Changes save on change, with an optimistic update and a rollback plus error notice.
  - States: loading (skeleton), empty, error with retry, and offline (controls disabled, with a notice).
- [ ] pt-PT copy (041d/e), new keys `screens.shopping.*`:
  - Aisles, as in 040 AC1: Frutas e legumes, Padaria, Talho, Peixaria, Charcutaria e queijos, Laticínios e ovos, Mercearia, Congelados, Bebidas, Casa e limpeza, Higiene, Outros.
  - QuickAdd:
    - Field and suggestions: "Adicionar", "Sugestões de produtos", "Adicionar «{name}»", "Produto novo · {aisle}", "{aisle} · recorrente", "Compras habituais", "Adicionar {name}" (chip aria-label).
    - Errors: "Precisas de ligação para criar um produto novo.", "O nome pode ter até 60 caracteres.", "Não foi possível adicionar. Tenta outra vez."
  - Recurring screen:
    - Heading and empty state: "Itens recorrentes", "Entram sozinhos na lista de compras, na semana certa.", "Ainda não há itens recorrentes", "Junta o que compram sempre, como leite ou detergente.", "Adicionar item recorrente".
    - Controls: "Frequência", "Todas as semanas", "De 2 em 2 semanas", "De 4 em 4 semanas", "Quantidade", "Diminuir quantidade de {name}", "Aumentar quantidade de {name}", "Deixar de repetir", "{name} já não se repete.", "Desfazer", "Próxima vez: semana de {date}" (only when `everyWeeks` > 1, date as "15 de dezembro").
    - States: "Não foi possível carregar os itens recorrentes.", "Precisas de ligação para alterar os itens recorrentes." Errors look like errors (icon + text, never colour alone).
- [ ] a11y: the combobox follows 026h (ADR-083 axe scoping while the menu is open). Chips, steppers and buttons are ≥ 44 px. The stepper buttons have accessible names, and the select is a native `<select>` with a label. It works at 360 px, and axe is clean in light and dark. "Desfazer" receives focus after removal.
- [ ] Token budget: N/A. There is no MCP change, and 043 adds `shopping`.

## Design
- **Domain (041a)**: `packages/domain/src/grocery/products.ts` (types, `productIndex`, `resolveProduct`, `guessAisle`, `suggestProducts`, `frequentProducts`, `withProductAisles`), `usage.ts` (`bumpUsage`, `usageScore`, `USAGE_DECAY = 0.9`), `recurring.ts` (`recurringDue`, `recurringDemand`) and `PRODUCT_BOUNDS` in `bounds.ts` (nameMax 60, aliasesMax 5, customMax 500, recurring qty limits). **041b**: `product-content.ts` (`validateProductContent`). It reuses `normaliseName`, `buildNameIndex`/`uniqueHit`, `SUGGEST_MIN_CHARS`, `FoodIssue`, `weekStart`/`daysBetween`, `kitchenStep`, and 040a's `ItemKey`/`Aisle`/`Demand`/`ShoppingList`/`itemKeyOf`. It is all pure, with `today` injected.
- **DB (041c)**: the next free migration number is `NNNN_household_product.sql`, and it is **create-only**. `household_product` has:
  - columns `id`, `household_id` (FK cascade), `item_key text`, `name text null`, `aisle text null`, `freq real not null default 0`, `last_week date null`, `every_weeks smallint null`, `recurring_qty real null`, `recurring_from date null`, `archived_at` and the timestamps;
  - unique `(household_id, item_key)`;
  - these CHECKs: `item_key` ~ `^(food|name):`; `name` and `aisle` both null or both set; `name` only on `name:` keys; `freq >= 0`; the three recurring columns all null or all set; `every_weeks IN (1,2,4)`; `recurring_qty > 0`.
  It is `household` in `TABLE_SCOPE` and not in `SHARED_EXCLUDED`. The server index is built once per cold start from `foodReference()` + `grocery.json` + `reference.json`.
- **API (041c)**: `apps/app/server/routes/products.ts`, mounted at `/api/products`. It uses the same-origin guard and the recipes rate limit on mutations, and `today` comes from the server clock at the route boundary.
- **UI (041d/e)**: `apps/app/src/shopping/` holds `api.ts`, `query.ts`, `product-index.ts` (lazy), `use-product-index.ts`, `QuickAdd.tsx` and `screens/Recorrentes.tsx`, with the route in `router.tsx` and strings in `i18n/pt-PT.ts`. `FoodCombobox` gains the optional `listLabel` and `onPick` props, and its existing behaviour stays the same.

## Test plan
- **Property tests** (041a; fast-check, fixed seed, ≥ 200 runs, synthetic names):
  - Every product key equals 040's `itemKeyOf` for its source, and no `buyAs` food is a product.
  - `resolveProduct` is idempotent, so resolving a resolved product's name returns the same key. Its "new" key is `name:<normaliseName(text)>`. It never returns an archived product as existing unless the key matches, which is the restore path.
  - `bumpUsage`:
    - Called twice in the same week, it equals one call.
    - `freq` never goes negative.
    - Buying never lowers `usageScore`.
    - The score is non-increasing in `today` with no purchases.
  - `suggestProducts`:
    - It is deterministic.
    - Excluded keys never appear, and the result is ≤ limit.
    - An exact match is always first.
    - With all usage equal, the order equals 026h's tier order.
    - Raising one product's usage never moves it down.
  - `recurringDue` is periodic with period `everyWeeks` and false before `from`. Every emitted demand passes through `aggregateDemand` without q.b. and lands on the product's key.
  - `withProductAisles` preserves the multiset of items and quantities.
- **Content (041b)**: single-fault injection per code with the exact path, the validator is total on arbitrary JSON, and the completeness test passes on the real file.
- **Contract tests** (041c):
  - Each route's success shape and each error code.
  - POST is idempotent, including the restore path.
  - `aisle` on a non-custom product is rejected.
  - The recurring `from` rule holds with an injected clock.
  - `recordBought` counts once per week and ignores unknown keys.
  - The 409 limit.
  - The household A/B isolation matrix on every route, and both members of one household see the same rows.
  - The migration test is green (create-only lint).
- **Component tests** (041d/e): picking an existing product calls `onAdd` without a POST, "Adicionar «X»" POSTs once, chips render only when the score is > 0, and stepper bounds hold. Undo restores the previous recurring value. Offline disables the controls.
- **E2E** (041e, synthetic users A/B):
  1. A adds "Leite meio-gordo" weekly and sets it to every 2 weeks.
  2. A adds a new custom product and sees it under "Outros" or the guessed aisle.
  3. B signs in and sees both.
  4. B taps "Deixar de repetir", then "Desfazer".
  The flow runs at 360 px with keyboard only and axe (scoped while the menu is open).
- Domain coverage stays ≥ 90%; `lazy-imports.test.ts` pins `product-index.ts` and the bundle budget.

## Out of scope
The Compras list, check-off calls to `recordBought`, merging manual items with generated ones and the custom-product delete UI (042). The `shopping` MCP tool (043). Pantry and "já temos em casa" (045). Activity log (046). Seasonal suggestions (047). Prices, brands, stores and store-specific packs (060/061). Renaming custom products (remove and add again). Custom units other than `unit`. Per-store aisle order. Purchase predictions (v1.5).

## Risks / notes
- If a content update makes a custom name equal a reference or food name, AC2's rule merges them and the custom row's usage carries over.
- If the client and server catalogs drift, the server is the authority: `QuickAdd` always uses the product the POST returns. The decay constant is a guess that 051/v1.5 can tune.

## Decision record
ADR-090 in `docs/decisions.md`.
