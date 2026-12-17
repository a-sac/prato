import fc from 'fast-check';
import { AISLES } from '../../src/grocery/aisles';
import type { Demand, GroceryFood, GroceryFoods } from '../../src/grocery/types';

export const RUNS = 200;

const IDS = ['f-a', 'f-b', 'f-c', 'f-d', 'f-e', 'f-raw', 'f-cooked'] as const;

/** Synthetic catalog: mixed units, packs, density, a `buyAs` pair. */
export function foodsFixture(): GroceryFoods {
  const m = new Map<string, GroceryFood>();
  m.set('f-a', { name: 'Alpha', basis: 'g', aisle: 'dryGoods', packs: [500, 1000] });
  m.set('f-b', {
    name: 'Beta',
    basis: 'ml',
    densityGPerMl: 0.91,
    aisle: 'dryGoods',
    buyUnit: 'ml',
  });
  m.set('f-c', { name: 'Gamma', basis: 'g', aisle: 'produce', gramsEach: 150, buyUnit: 'unit' });
  m.set('f-d', {
    name: 'Delta',
    basis: 'g',
    aisle: 'dairy',
    gramsEach: 60,
    buyUnit: 'unit',
    packs: [6, 12],
  });
  m.set('f-e', { name: 'Epsilon', basis: 'g', aisle: 'butcher' });
  m.set('f-raw', { name: 'Raw', basis: 'g', aisle: 'dryGoods', packs: [1000] });
  m.set('f-cooked', {
    name: 'Cooked',
    basis: 'g',
    aisle: 'dryGoods',
    buyAs: { foodId: 'f-raw', factor: 0.4 },
  });
  return m;
}

export const demandArb: fc.Arbitrary<Demand> = fc.record(
  {
    foodId: fc.constantFrom(...IDS, 'f-missing'),
    name: fc.constantFrom('Ervas Aromáticas', 'ervas aromaticas', 'Sal', 'Pimenta'),
    unit: fc.constantFrom('g', 'ml', 'unit'),
    qty: fc.oneof(
      { weight: 8, arbitrary: fc.integer({ min: 1, max: 4000 }).map((n) => n / 4) },
      { weight: 1, arbitrary: fc.constant(null) },
    ),
    gramsEach: fc.integer({ min: 10, max: 300 }),
    use: fc.constantFrom('r-1', 'r-2', 'r-3'),
  },
  { requiredKeys: ['unit', 'qty'] },
);

export const demandsArb = fc.array(demandArb, { maxLength: 14 });

export { AISLES };
