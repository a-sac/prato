# Food catalog: sources and licences

`catalog.json` is Prato's own curation: ids, pt-PT names, aliases, exchange category, density and source codes. It is MIT-licensed like the rest of the repository. It contains no nutrient values (ADR-015).

| Source | Use | Terms |
|---|---|---|
| Ciqual (ANSES), Etalab 2.0 | Nutrient values may be committed (spec 021a), with attribution. | Reuse and redistribution allowed with attribution (source and date of last update). |
| INSA TCA (PortFIR) | Preferred source. Values are never committed. They are imported locally or at build time (021b) and shown with the INSA attribution and version. | Use with visible attribution; redistribution is not granted. |
| USDA FoodData Central | Fills gaps only. | CC0, credit requested. |
| Open Food Facts (ODbL) | Not used for generic foods. | Share-alike; kept out of this table. |

## Allergens

`allergens.json` maps every catalog id to the EU 1169/2011 Annex II allergens (plus `lactose`) the food normally contains. It is Prato's own curation, MIT-licensed. When in doubt a food is tagged; an empty list means reviewed, none. Recipes derive their allergens from it on every read.
