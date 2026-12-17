# Food catalog: sources and licences

`catalog.json` is Prato's own curation: ids, pt-PT names, aliases, exchange category, density and source codes. It is MIT-licensed like the rest of the repository. It contains no nutrient values (ADR-015).

| Source                     | Use                                                                                                                                              | Terms                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Ciqual (ANSES), Etalab 2.0 | Nutrient values are committed in `sources/ciqual-2025.json` (spec 021a), with attribution.                                                                                  | Reuse and redistribution allowed with attribution (source and date of last update). |
| INSA TCA (PortFIR)         | Preferred source. Values are never committed. They are imported locally or at build time (021b) and shown with the INSA attribution and version. | Use with visible attribution; redistribution is not granted.                        |
| USDA FoodData Central      | Fills gaps only.                                                                                                                                 | CC0, credit requested.                                                              |
| Open Food Facts (ODbL)     | Not used for generic foods.                                                                                                                      | Share-alike; kept out of this table.                                                |

## Allergens

`allergens.json` maps every catalog id to the EU 1169/2011 Annex II allergens (plus `lactose`) the food normally contains. It is Prato's own curation, MIT-licensed. When in doubt a food is tagged; an empty list means reviewed, none. Recipes derive their allergens from it on every read.

## Grocery reference

`grocery.json` gives every catalog id its supermarket aisle and, where useful, the unit it is bought in, a typical weight per unit, typical Portuguese pack sizes and, for cooked foods, the raw food to buy and a yield factor (`buyAs`). It is Prato's own curation, MIT-licensed. Factors (for example cooked rice and pasta about 0.4 raw per cooked gram, grilled chicken about 1.33, cooked fish about 1.3) are rounded estimates from common cooking yields. Weights per unit and pack sizes are typical values seen on Portuguese supermarket shelves, rounded. Real store pack sizes replace them in 061. `cookedWeight` marks cooked foods with no raw catalog entry whose weight differs from the raw one by more than 20%. No data from `data/` is used.

## Ciqual 2025 attribution and transformations

`sources/ciqual-2025.json` contains values derived from the Ciqual French food composition table.

- Source: Table Ciqual 2025, ANSES (Agence nationale de sécurité sanitaire de l'alimentation, de l'environnement et du travail), https://doi.org/10.57745/RDMHWY, last updated 2025-11-03.
- Licence: Etalab 2.0 (Licence Ouverte). The data was modified as listed below; ANSES does not endorse this derivative.
- The sha256 of the raw file and the source header of every column are recorded in the JSON (`file`, `columns`).

Transformations applied by `apps/app/scripts/foods/`:

1. Column subset: only the 11 nutrients Prato uses (energy with Jones factor and fibre, protein with Jones factor, carbohydrate, fat, fibre, sugars, saturated fat, salt, sodium, water, alcohol) and, per food, its code and French name.
2. Row subset: only the foods referenced by `catalog.json`, sorted by code.
3. Values written with a decimal comma read as decimal numbers (decimal comma to decimal point).
4. Censored values: `traces` and `< x` become 0 with a `censored` flag recording the original (`trace` or the bound); unknown values (`-`) stay unknown, never 0.
5. Whitespace in names collapsed to single spaces and trimmed.

## Catalog conventions

- Unqualified meat and fish entries (for example `lombo-de-porco`, `coxa-de-frango`) mean raw weight, because recipes and shopping use raw weights. Cooked variants carry an explicit state in the id and name (`-cozido`, `-grelhado`).
- `refNotes.<source>` records proxy uncertainty: `{ match: 'exact' | 'approx', note }`. No note means exact. `approx` means the source row is a stand-in (another species, a sweetened variant, an average row), and consumers must present the values as an estimate ("estimativa"). The type is exported from the domain (`RefNote`) and is available on every built `Food`.
- `bacalhau-cru` is dried salted cod as sold, before soaking (Ciqual 26098); soaked cod is not a catalog entry.

## Product reference

`content/products/reference.json` lists generic non-food and pantry extras (cleaning, paper goods, personal care, drinks and dry goods that are not in the food catalog) with their supermarket aisle. It is Prato's own curation, MIT-licensed. It has no brands, prices or data from `data/`.

## Recipe bank

The recipe bank in `content/recipes/` links to this catalog by `foodId`. Its provenance and review checklist are in `content/recipes/NOTICE.md`.

## Seasonal calendar

The seasonal produce calendar in `content/seasonal/` has its own sources and terms: see `content/seasonal/NOTICE.md`.
