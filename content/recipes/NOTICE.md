# Recipe bank: provenance and review

`bank-a.json`, `bank-b.json` and `bank-c.json` are Prato's own recipes, MIT-licensed like the rest of the repository. Every name, step and note was written fresh by Prato from general culinary knowledge. Nothing is copied or closely paraphrased from any book, site, video or brand, and no chef or publisher is named. Traditional dishes are named generically and labelled "Tradicional portuguesa · versão Prato"; the others "Receita original Prato".

Ingredients are linked to the food catalog (`content/foods/`) by an explicit `foodId`; allergens are derived from `content/foods/allergens.json` on every read. The bank holds no person or household data and nothing from `data/`.

Bimby e Thermomix são marcas dos respetivos titulares; o Prato não tem qualquer ligação a elas; os passos para robot de cozinha são genéricos.

A bank `id` is permanent: it is never deleted or reused, only corrected in place, because stored week proposals refer to it as `bank:<id>` and household copies keep it as `bank_id` (ADR-109).

Files are checked by `validateBank` (`packages/domain/src/recipes/bank.ts`), the content test `packages/domain/test/content-bank.test.ts` and `pnpm --filter @prato/app bank:summary content/recipes/bank-a.json`, whose table goes in each batch PR body.

## Review checklist (record pass/fail per item for every recipe)

1. Validator, mix test and summary table green.
2. Original wording; traditional dishes named generically.
3. Each `foodId` matches the ingredient and its raw/cooked state; quantities plausible for the servings.
4. Unlinked ingredients declare allergens; anything ambiguous is tagged (when in doubt, tag).
5. Food safety: poultry, pork and minced meat cooked through; no raw or undercooked egg in uncooked dishes; dried cod soaking stated in notes (soaking time excluded from `totalMinutes`); `freezes` only where true.
6. Neutral wording, no health or diet claims, no "light/fit" framing, no extreme or restrictive dishes, nothing that reads as advice.
7. Robot steps generic (heated kitchen robot: "copo", "cesto de vapor", speeds as "velocidade lenta", °C and min/s) and consistent with the main version's ingredients.
8. No instructions aimed at a model or app (text is data).
9. No personal data, brands or `data/` content.

## Catalog gaps found while writing batch A

Counted foods that would help future batches and are missing from the catalog (follow-up catalog item, not added here): fresh herbs are kept unquantified; tinned tomato, cooked mussels in shell and canned chickpeas packs have no dedicated entry. Raw broccoli and raw or frozen peas are also missing: batch A links the cooked entries and says so in the ingredient name ("peso cozido"). The dry salted cod entry is used for soaked-cod dishes with the dry weight stated.
