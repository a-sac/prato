/** Hand-written synthetic plan and foods with round numbers. Invented, not from any real plan or table. */
import type { Food, Nutrients } from '../../src/foods/types';
import type { PlanRulesContent } from '../../src/plan-rules/types';

const n = (energyKcal: number, proteinG: number, carbsG: number, fatG: number, fibreG: number) =>
  ({
    energyKcal,
    proteinG,
    carbsG,
    fatG,
    fibreG,
    sugarsG: null,
    saturatedFatG: null,
    saltG: null,
    sodiumMg: null,
    waterG: null,
    alcoholG: null,
  }) satisfies Nutrients;

const food = (
  id: string,
  name: string,
  aliases: string[],
  nutrients: Nutrients,
  source: Food['source']['source'] = 'ciqual',
  version = '2025',
): Food => ({
  id,
  name,
  aliases,
  category: 'other',
  basis: 'g',
  refs: { [source]: '1' },
  nutrients,
  source: { source, version, code: '1' },
});

export const FOOD_RICE = food('f-rice', 'Arroz cozido', [], n(130, 3, 28, 0, 1));
export const FOOD_BREAD = food('f-bread', 'Pão de mistura', ['pao'], n(250, 8, 50, 2, 4));
export const FOOD_CHICKEN = food('f-chicken', 'Frango grelhado', [], n(120, 24, 0, 2, 0));
export const FOOD_APPLE = food('f-apple', 'Maçã', [], n(50, 0, 12, 0, 2), 'insa-tca', '6.0');

export const SYNTHETIC_FOODS: readonly Food[] = [FOOD_RICE, FOOD_BREAD, FOOD_CHICKEN, FOOD_APPLE];

/**
 * - `cereals`: rice 100 g (by foodId) and bread 50 g (by alias): kcal 125–130, mean 127.5.
 * - `fruit`: one apple equivalent of 200 g: a point, 100 kcal.
 * - `protein`: chicken 100 g plus one unmatched food: partial.
 * Every slot is rest-only, so training falls back to rest.
 */
export const DERIVED_PLAN: PlanRulesContent = {
  groups: [
    {
      id: 'cereals',
      name: 'Cereais',
      equivalents: [
        { food: 'Arroz', grams: 100, foodId: 'f-rice' },
        { food: 'Pão', grams: 50 },
      ],
    },
    { id: 'fruit', name: 'Fruta', equivalents: [{ food: 'maçã', grams: 200 }] },
    {
      id: 'protein',
      name: 'Proteína',
      equivalents: [
        { food: 'Frango grelhado', grams: 100 },
        { food: 'Alimento inventado', grams: 100 },
      ],
    },
  ],
  slots: [
    {
      kind: 'breakfast',
      dayTypes: ['rest'],
      exchanges: [
        { groupId: 'cereals', portions: 2 },
        { groupId: 'fruit', portions: 1 },
      ],
    },
    {
      kind: 'lunch',
      dayTypes: ['rest'],
      exchanges: [
        { groupId: 'cereals', portions: 1 },
        { groupId: 'protein', portions: 1.5 },
      ],
      targets: { kcal: { min: 400, max: 500, source: 'dietitian', reviewStatus: 'pending' } },
    },
    { kind: 'afternoonSnack', dayTypes: ['rest'], exchanges: [], notes: 'Livre' },
  ],
  daily: {
    rest: {
      kcal: { min: 1800, max: 2000, source: 'dietitian', reviewStatus: 'confirmedByDietitian' },
    },
  },
  rules: [],
};
