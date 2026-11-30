import fc from 'fast-check';
import { EXCHANGE_CATEGORIES } from '../../src/foods/types';
import type { CatalogEntry, FoodTable, Nutrients, SourceTable } from '../../src/foods/types';

const g = (max = 15) => fc.integer({ min: 0, max: max * 10 }).map((n) => n / 10);
const opt = <T>(a: fc.Arbitrary<T>) => fc.option(a, { nil: null });

/** Within every bound; Atwater and salt/sodium may disagree (that is only a warning). */
export const validNutrientsArb: fc.Arbitrary<Nutrients> = fc
  .record({
    energyKcal: fc.integer({ min: 0, max: 900 }),
    proteinG: g(),
    carbsG: g(),
    fatG: g(),
    fibreG: g(),
    sugarFrac: fc.double({ min: 0, max: 1, noNaN: true }),
    satFrac: fc.double({ min: 0, max: 1, noNaN: true }),
    useSugars: fc.boolean(),
    useSat: fc.boolean(),
    saltG: opt(g(100)),
    sodiumMg: opt(fc.integer({ min: 0, max: 40000 })),
    waterG: opt(g()),
    alcoholG: opt(g()),
  })
  .map((r) => ({
    energyKcal: r.energyKcal,
    proteinG: r.proteinG,
    carbsG: r.carbsG,
    fatG: r.fatG,
    fibreG: r.fibreG,
    sugarsG: r.useSugars ? r.carbsG * r.sugarFrac : null,
    saturatedFatG: r.useSat ? r.fatG * r.satFrac : null,
    saltG: r.saltG,
    sodiumMg: r.sodiumMg,
    waterG: r.waterG,
    alcoholG: r.alcoholG,
  }));

export const validFoodTableArb: fc.Arbitrary<FoodTable> = fc
  .array(validNutrientsArb, { minLength: 1, maxLength: 6 })
  .map((ns) => ({ foods: ns.map((nutrients) => ({ nutrients })) }));

export const SYNTHETIC_NUTRIENTS: Nutrients = {
  energyKcal: 200,
  proteinG: 10,
  carbsG: 20,
  fatG: 8,
  fibreG: 2,
  sugarsG: 5,
  saturatedFatG: 2,
  saltG: 0.5,
  sodiumMg: 200,
  waterG: 50,
  alcoholG: null,
};

export const catalogEntryArb = (i: number): fc.Arbitrary<CatalogEntry> =>
  fc.constantFrom(...EXCHANGE_CATEGORIES).map((category) => ({
    id: `f-${String(i)}`,
    name: `Alimento ${String(i)}`,
    aliases: [`Apelido ${String(i)}`],
    category,
    basis: 'g' as const,
    refs: {},
  }));

export const sourceTableArb = (
  source: SourceTable['source'],
  codes: readonly string[],
): fc.Arbitrary<SourceTable> =>
  fc.array(validNutrientsArb, { minLength: codes.length, maxLength: codes.length }).map((ns) => ({
    source,
    version: '1',
    licence: 'Licence',
    attribution: 'Attribution',
    rows: codes.map((code, i) => ({ code, nutrients: ns[i] ?? SYNTHETIC_NUTRIENTS })),
  }));
