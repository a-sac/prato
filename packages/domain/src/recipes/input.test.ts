import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CATALOG, FOODS, validRecipeArb } from '../../test/arbitraries/recipes';
import { recipeContains } from './allergens';
import { EQUIPMENT } from '../context/types';
import { SENSITIVITIES } from '../sensitivities';
import { fromRecipeInput, RECIPE_INPUT_SHAPE, toRecipeInput } from './input';
import { prepareRecipeInput } from './prepare';
import {
  INGREDIENT_UNITS,
  RECIPE_EFFORTS,
  RECIPE_PROTEINS,
  RECIPE_TAGS,
  type RecipeContent,
} from './types';
import { validateRecipe } from './validate';

const cfg = { numRuns: 200, seed: 35 };

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Reflect.ownKeys(v)) deepFreeze((v as Record<PropertyKey, unknown>)[k]);
  }
  return v;
}

/** The recipe without any `foodId` (model input never carries one). */
const unlinked = (r: RecipeContent): RecipeContent => ({
  ...r,
  ingredients: r.ingredients.map((ing) => {
    const rest = { ...ing };
    delete rest.foodId;
    return rest;
  }),
});
const renamed = (r: RecipeContent): RecipeContent => ({
  ...r,
  ingredients: r.ingredients.map((ing, k) => ({ ...ing, key: `i${String(k + 1)}` })),
});

const minimal = {
  name: 'Prato sintético',
  servings: 2,
  meals: ['dinner'],
  totalMinutes: 30,
  activeMinutes: 10,
  effort: 'easy',
  protein: 'eggs',
  ingredients: [
    { name: 'Ovo sintético', qty: 2, unit: 'unit', gramsEach: 50, contains: ['eggs'] },
    { name: 'Sal', qty: null, unit: 'g', contains: [] },
  ],
  steps: ['Cozer.'],
};

describe('fromRecipeInput (AC1)', () => {
  it('adds v, empty equipment and tags, and positional keys', () => {
    const r = fromRecipeInput(minimal);
    expect(r).toEqual({
      ok: true,
      value: {
        ...minimal,
        v: 1,
        equipment: [],
        tags: [],
        ingredients: [
          { key: 'i1', ...minimal.ingredients[0] },
          { key: 'i2', ...minimal.ingredients[1] },
        ],
      },
    });
    if (r.ok) expect(validateRecipe(r.value, FOODS).ok).toBe(true);
  });

  it('keeps given equipment and tags', () => {
    const r = fromRecipeInput({ ...minimal, equipment: ['oven'], tags: ['batch'] });
    expect(r.ok && r.value).toMatchObject({ equipment: ['oven'], tags: ['batch'] });
  });

  it('rejects v, ingredient key and foodId with one unknownKey each at their path', () => {
    const ingredients = [...minimal.ingredients, { name: 'X', qty: 1, unit: 'g', contains: [] }];
    const input = {
      ...minimal,
      v: 1,
      ingredients: [
        ingredients[0],
        ingredients[1],
        { ...ingredients[2], key: 'k', foodId: 'f-milk' },
      ],
    };
    expect(fromRecipeInput(input)).toEqual({
      ok: false,
      issues: [
        { code: 'unknownKey', path: 'v' },
        { code: 'unknownKey', path: 'ingredients[2].key' },
        { code: 'unknownKey', path: 'ingredients[2].foodId' },
      ],
    });
  });

  it.each([null, 1, 'x', [], [minimal], true])('gives badShape at "" for %j', (input) => {
    expect(fromRecipeInput(input)).toEqual({
      ok: false,
      issues: [{ code: 'badShape', path: '' }],
    });
  });

  it('leaves non-object ingredients and a non-array list for the validator', () => {
    const a = fromRecipeInput({ ...minimal, ingredients: [1, null] });
    expect(a.ok && a.value.ingredients).toEqual([1, null]);
    const b = fromRecipeInput({ ...minimal, ingredients: 'x' });
    expect(b.ok && b.value.ingredients).toBe('x');
  });

  it('I1 round trip: from(to(r)) is r with keys i1…iN, valid exactly when r is', () => {
    fc.assert(
      fc.property(validRecipeArb, (raw) => {
        const r = unlinked(raw);
        const back = fromRecipeInput(toRecipeInput(r, FOODS));
        expect(back).toEqual({ ok: true, value: renamed(r) });
        if (back.ok) {
          expect(validateRecipe(back.value, FOODS).ok).toBe(validateRecipe(r, FOODS).ok);
        }
      }),
      cfg,
    );
  });

  it('toRecipeInput drops v, key and foodId', () => {
    fc.assert(
      fc.property(validRecipeArb, (r) => {
        const out = toRecipeInput(r, FOODS);
        expect('v' in out).toBe(false);
        for (const ing of out.ingredients) {
          expect('key' in ing).toBe(false);
          expect('foodId' in ing).toBe(false);
        }
      }),
      cfg,
    );
  });

  it("toRecipeInput -> add never drops a linked food's allergens (names linking or not)", () => {
    const names = [...CATALOG.map((c) => c.name), 'Bebida da casa'];
    fc.assert(
      fc.property(validRecipeArb, fc.array(fc.nat()), (raw, picks) => {
        // Some linked ingredients get a catalog name (relinks), others a name with no hit.
        const r: RecipeContent = {
          ...raw,
          ingredients: raw.ingredients.map((ing, k) =>
            ing.foodId === undefined || picks[k] === undefined
              ? ing
              : { ...ing, name: names[picks[k] % names.length] ?? ing.name },
          ),
        };
        const before = recipeContains(r, FOODS) ?? [...SENSITIVITIES];
        const back = fromRecipeInput(toRecipeInput(r, FOODS));
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        const prepared = prepareRecipeInput(back.value, CATALOG, FOODS) as RecipeContent;
        const v = validateRecipe(prepared, FOODS);
        expect(v.ok).toBe(true);
        const after = recipeContains(prepared, FOODS) ?? [];
        for (const s of before) expect(after).toContain(s);
      }),
      cfg,
    );
  });

  it("toRecipeInput carries the food's allergens, or every allergen when the food is unknown", () => {
    const r: RecipeContent = {
      v: 1,
      name: 'Prato sintético',
      servings: 2,
      meals: ['dinner'],
      totalMinutes: 30,
      activeMinutes: 10,
      effort: 'easy',
      equipment: [],
      protein: 'eggs',
      tags: [],
      ingredients: [
        {
          key: 'a',
          name: 'Bebida da casa',
          foodId: 'f-milk',
          contains: ['sesame'],
          qty: 100,
          unit: 'ml',
        },
        { key: 'b', name: 'Coisa', foodId: 'f-gone', contains: [], qty: 1, unit: 'g' },
      ],
      steps: ['Misturar.'],
    };
    const out = toRecipeInput(r, FOODS);
    expect(out.ingredients[0]?.contains).toEqual(
      SENSITIVITIES.filter((s) => ['milk', 'sesame', 'lactose'].includes(s)),
    );
    expect(out.ingredients[1]?.contains).toEqual([...SENSITIVITIES]);
  });

  it('toRecipeInput keeps own allergens of an unknown food whose name links again', () => {
    const r: RecipeContent = {
      v: 1,
      name: 'Prato sintético',
      servings: 2,
      meals: ['dinner'],
      totalMinutes: 30,
      activeMinutes: 10,
      effort: 'easy',
      equipment: [],
      protein: 'eggs',
      tags: [],
      ingredients: [
        {
          key: 'a',
          name: 'Legume sintetico',
          foodId: 'f-gone',
          contains: ['sesame'],
          qty: 1,
          unit: 'g',
        },
      ],
      steps: ['Misturar.'],
    };
    const back = fromRecipeInput(toRecipeInput(r, FOODS));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const prepared = prepareRecipeInput(back.value, CATALOG, FOODS) as RecipeContent;
    expect(validateRecipe(prepared, FOODS).ok).toBe(true);
    expect(recipeContains(prepared, FOODS)).toContain('sesame');
  });

  it('I2: an injected v, key or foodId gives exactly one unknownKey at that path', () => {
    fc.assert(
      fc.property(
        validRecipeArb,
        fc.constantFrom('v', 'key', 'foodId'),
        fc.nat(),
        fc.jsonValue(),
        (raw, what, at, val) => {
          const input = toRecipeInput(unlinked(raw), FOODS) as unknown as Record<
            string,
            unknown
          > & {
            ingredients: Record<string, unknown>[];
          };
          let path = 'v';
          if (what === 'v') input.v = val;
          else {
            const k = at % input.ingredients.length;
            input.ingredients = input.ingredients.map((ing, j) =>
              j === k ? { ...ing, [what]: val } : ing,
            );
            path = `ingredients[${String(k)}].${what}`;
          }
          const r = fromRecipeInput(input);
          expect(r).toEqual({ ok: false, issues: [{ code: 'unknownKey', path }] });
        },
      ),
      cfg,
    );
  });

  it('I3: total on any JSON value, and frozen input is unchanged', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.jsonValue(),
          validRecipeArb.map((r) => toRecipeInput(r, FOODS) as unknown),
          fc.record({ ingredients: fc.array(fc.jsonValue()) }),
        ),
        (input) => {
          const before = JSON.stringify(input);
          const r = fromRecipeInput(deepFreeze(input));
          expect(typeof r.ok).toBe('boolean');
          expect(JSON.stringify(input)).toBe(before);
        },
      ),
      cfg,
    );
  });
});

describe('RECIPE_INPUT_SHAPE (AC2)', () => {
  it('is built from the exported vocabularies', () => {
    for (const list of [
      RECIPE_PROTEINS,
      EQUIPMENT,
      RECIPE_TAGS,
      SENSITIVITIES,
      INGREDIENT_UNITS,
      RECIPE_EFFORTS,
    ]) {
      expect(RECIPE_INPUT_SHAPE).toContain(list.join('|'));
    }
  });

  it('names every input field and never v, key or foodId', () => {
    expect(RECIPE_INPUT_SHAPE.startsWith('{name,servings,meals:[lunch|dinner],')).toBe(true);
    expect(RECIPE_INPUT_SHAPE).toContain(
      'ingredients:[{name,qty:number|null(q.b.),unit:g|ml|unit,gramsEach?,contains?:[allergen]}]',
    );
    expect(RECIPE_INPUT_SHAPE).toContain(
      'steps:[text],bimby?:{steps,totalMinutes,activeMinutes},notes?,source?:{label,url?}}; allergen=',
    );
    expect(RECIPE_INPUT_SHAPE).not.toMatch(/\bv\b|\bkey\b|foodId/);
  });
});
