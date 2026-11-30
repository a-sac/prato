import fc from 'fast-check';
import { FOOD_SOURCE_IDS, type Food } from '../../src/foods/types';
import type { PlanRulesContent } from '../../src/plan-rules/types';
import { validNutrientsArb } from './foods';
import { validPlanArb } from './plan-rules';

export interface DerivedInput {
  readonly content: PlanRulesContent;
  readonly foods: readonly Food[];
}

/** Synthetic food `f-i` named `Comida i` (never matches a plan's `Alimento n`). */
export const foodArb = (i: number): fc.Arbitrary<Food> =>
  fc
    .record({
      nutrients: validNutrientsArb,
      source: fc.constantFrom(...FOOD_SOURCE_IDS),
      version: fc.constantFrom('1', '2'),
    })
    .map(({ nutrients, source, version }) => ({
      id: `f-${String(i)}`,
      name: `Comida ${String(i)}`,
      aliases: [],
      category: 'other' as const,
      basis: 'g' as const,
      refs: { [source]: '1' },
      nutrients,
      source: { source, version, code: '1' },
    }));

/**
 * A valid plan plus valid foods. Each equivalent resolves by `foodId` when its mask bit is set and
 * stays unresolved (no foodId, no name match) otherwise. `resolved: 'all'` sets every bit.
 */
export const derivedInputArb = (
  opts: { readonly resolved?: 'all' | 'mixed' } = {},
): fc.Arbitrary<DerivedInput> =>
  validPlanArb.chain((content) => {
    const count = content.groups.reduce((n, g) => n + g.equivalents.length, 0);
    const bit = opts.resolved === 'all' ? fc.constant(true) : fc.boolean();
    return fc
      .integer({ min: 1, max: 8 })
      .chain((nFoods) =>
        fc.record({
          foods: fc.tuple(...Array.from({ length: nFoods }, (_, i) => foodArb(i))),
          picks: fc.array(fc.nat({ max: nFoods - 1 }), { minLength: count, maxLength: count }),
          mask: fc.array(bit, { minLength: count, maxLength: count }),
        }),
      )
      .map(({ foods, picks, mask }) => {
        let k = 0;
        const groups = content.groups.map((g) => ({
          ...g,
          equivalents: g.equivalents.map((e) => {
            const i = k++;
            const rest = {
              food: e.food,
              grams: e.grams,
              ...(e.measure === undefined ? {} : { measure: e.measure }),
            };
            return mask[i] ? { ...rest, foodId: `f-${String(picks[i] ?? 0)}` } : rest;
          }),
        }));
        return { content: { ...content, groups }, foods };
      });
  });
