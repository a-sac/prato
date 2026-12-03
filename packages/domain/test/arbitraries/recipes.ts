import fc from 'fast-check';
import { EQUIPMENT } from '../../src/context/types';
import type { CatalogEntry } from '../../src/foods/types';
import { recipeFoods } from '../../src/recipes/allergens';
import {
  INGREDIENT_UNITS,
  RECIPE_EFFORTS,
  RECIPE_PROTEINS,
  RECIPE_TAGS,
  type Ingredient,
  type RecipeContent,
} from '../../src/recipes/types';
import { SENSITIVITIES } from '../../src/sensitivities';

/** Synthetic foods only. */
export const CATALOG: readonly CatalogEntry[] = [
  {
    id: 'f-flour',
    name: 'Farinha sintetica',
    aliases: ['pó branco'],
    category: 'cereals-tubers',
    basis: 'g',
    refs: {},
  },
  {
    id: 'f-oil',
    name: 'Oleo sintetico',
    aliases: [],
    category: 'fats-oils',
    basis: 'ml',
    densityGPerMl: 0.9,
    refs: {},
  },
  {
    id: 'f-milk',
    name: 'Leite sintetico',
    aliases: [],
    category: 'dairy',
    basis: 'ml',
    densityGPerMl: 1.03,
    refs: {},
  },
  {
    id: 'f-veg',
    name: 'Legume sintetico',
    aliases: [],
    category: 'vegetables',
    basis: 'g',
    refs: {},
  },
  {
    id: 'f-salt',
    name: 'Sal sintetico',
    aliases: ['sal'],
    category: 'other',
    basis: 'g',
    refs: {},
  },
  { id: 'f-dup-a', name: 'Duplo', aliases: [], category: 'other', basis: 'g', refs: {} },
  { id: 'f-dup-b', name: 'duplo', aliases: [], category: 'other', basis: 'g', refs: {} },
];
export const ALLERGENS = {
  'f-flour': ['gluten'],
  'f-milk': ['milk', 'lactose'],
  'f-salt': [],
  'f-oil': [],
  'f-veg': [],
  'f-dup-a': [],
  'f-dup-b': [],
} as const;
export const FOODS = recipeFoods(CATALOG, ALLERGENS);

const foodIdArb = fc.constantFrom(...CATALOG.map((c) => c.id));
const sensArb = fc.uniqueArray(fc.constantFrom(...SENSITIVITIES), { maxLength: 4 });

/** Mapped ingredient that is convertible by construction (g, or ml for foods with density, or unit with gramsEach). */
const mappedArb = (key: string): fc.Arbitrary<Ingredient> =>
  fc
    .record({
      foodId: foodIdArb,
      unit: fc.constantFrom(...INGREDIENT_UNITS),
      q: fc.integer({ min: 1, max: 400 }),
      qb: fc.boolean(),
      each: fc.integer({ min: 1, max: 20 }),
      own: fc.option(sensArb, { nil: undefined }),
    })
    .map(({ foodId, unit: u, q, qb, each, own }) => {
      const hasDensity = FOODS.get(foodId)?.densityGPerMl !== undefined;
      const unit = u === 'ml' && !hasDensity ? 'g' : u;
      return {
        key,
        name: `Ingrediente ${key}`,
        qty: qb ? null : unit === 'unit' ? q / 4 : q,
        unit,
        foodId,
        ...(unit === 'unit' ? { gramsEach: each } : {}),
        ...(own === undefined ? {} : { contains: own }),
      };
    });

const freeArb = (key: string): fc.Arbitrary<Ingredient> =>
  fc
    .record({ q: fc.integer({ min: 1, max: 400 }), unit: fc.constantFrom('g', 'ml'), c: sensArb })
    .map(({ q, unit, c }) => ({ key, name: `Livre ${key}`, qty: q, unit, contains: c }));

export const validRecipeArb: fc.Arbitrary<RecipeContent> = fc
  .record({
    n: fc.integer({ min: 1, max: 8 }),
    servings: fc.integer({ min: 1, max: 50 }),
    total: fc.integer({ min: 0, max: 600 }),
    activeFrac: fc.double({ min: 0, max: 1, noNaN: true }),
    effort: fc.constantFrom(...RECIPE_EFFORTS),
    protein: fc.constantFrom(...RECIPE_PROTEINS),
    meals: fc.subarray(['lunch', 'dinner'] as const, { minLength: 1 }),
    equipment: fc.subarray([...EQUIPMENT]),
    tags: fc.subarray([...RECIPE_TAGS]),
    steps: fc.array(fc.constantFrom('Passo um.', 'Passo\ndois.'), { minLength: 1, maxLength: 5 }),
    bimby: fc.boolean(),
  })
  .chain((r) =>
    fc
      .tuple(
        ...Array.from({ length: r.n }, (_, i) =>
          fc.oneof(mappedArb(`i-${String(i)}`), freeArb(`i-${String(i)}`)),
        ),
      )
      .map((ingredients): RecipeContent => {
        const active = Math.floor(r.total * r.activeFrac);
        return {
          v: 1,
          name: 'Receita sintetica r-001',
          servings: r.servings,
          meals: r.meals,
          totalMinutes: r.total,
          activeMinutes: active,
          effort: r.effort,
          equipment: r.equipment,
          protein: r.protein,
          tags: r.tags,
          ingredients,
          steps: r.steps,
          ...(r.bimby
            ? { bimby: { steps: ['Bimby.'], totalMinutes: r.total, activeMinutes: active } }
            : {}),
        };
      }),
  );
