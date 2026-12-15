/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes of equal-length arrays */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FOODS, CATALOG, validRecipeArb } from '../../test/arbitraries/recipes';
import { SENSITIVITIES } from '../sensitivities';
import { RECIPE_BOUNDS } from './bounds';
import { recipeContains } from './allergens';
import { ingredientGrams } from './grams';
import { matchIngredients } from './mapping';
import { prepareRecipeInput } from './prepare';
import { normaliseName } from '../foods/normalise';
import { bankCandidates, bankIdOf, recipePool, toPlannerRecipe } from './pool';
import { servingSummary } from './summary';
import type { Ingredient, RecipeContent } from './types';
import { validateRecipe } from './validate';

const cfg = { numRuns: 200, seed: 26 };

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Reflect.ownKeys(v)) deepFreeze((v as Record<PropertyKey, unknown>)[k]);
  }
  return v;
}

const ing0 = (over: Record<string, unknown>): Record<string, unknown> => ({
  key: 'i-0',
  name: 'Ingrediente i-0',
  ...over,
});
const withIng0 = (r: RecipeContent, i: Record<string, unknown>): unknown => ({
  ...r,
  ingredients: [i, ...r.ingredients.slice(1)],
});

/** One fault per AC2-AC5 error code: the edit and the single issue it must raise. */
const FAULTS: Record<string, { edit: (r: RecipeContent) => unknown; path: string }> = {
  unknownKey: { edit: (r) => ({ ...r, extra: 1 }), path: '' },
  badShape: { edit: (r) => ({ ...r, servings: 'x' }), path: 'servings' },
  badText: { edit: (r) => ({ ...r, name: 'a\u0000b' }), path: 'name' },
  blank: { edit: (r) => ({ ...r, name: '' }), path: 'name' },
  tooLong: { edit: (r) => ({ ...r, name: 'a'.repeat(81) }), path: 'name' },
  badUrl: { edit: (r) => ({ ...r, source: { label: 'x', url: 'http://x' } }), path: 'source.url' },
  outOfBounds: { edit: (r) => ({ ...r, servings: 0 }), path: 'servings' },
  badStep: {
    edit: (r) => withIng0(r, ing0({ qty: 0.3, unit: 'unit', contains: [] })),
    path: 'ingredients[0].qty',
  },
  notFinite: { edit: (r) => ({ ...r, servings: Number.NaN }), path: 'servings' },
  tooMany: { edit: (r) => ({ ...r, steps: Array<string>(41).fill('Passo.') }), path: 'steps' },
  duplicate: { edit: (r) => ({ ...r, tags: ['raw', 'raw'] }), path: 'tags[1]' },
  noMeal: { edit: (r) => ({ ...r, meals: [], tags: [] }), path: 'meals' },
  unknownValue: { edit: (r) => ({ ...r, effort: 'x' }), path: 'effort' },
  derivedTag: { edit: (r) => ({ ...r, tags: ['fish'] }), path: 'tags[0]' },
  activeOverTotal: {
    edit: (r) => ({ ...r, totalMinutes: 10, activeMinutes: 11 }),
    path: 'activeMinutes',
  },
  unknownFoodId: {
    edit: (r) => withIng0(r, ing0({ qty: null, unit: 'g', foodId: 'nope' })),
    path: 'ingredients[0].foodId',
  },
  notConvertible: {
    edit: (r) => withIng0(r, ing0({ qty: 1, unit: 'ml', foodId: 'f-flour' })),
    path: 'ingredients[0].unit',
  },
  missingContains: {
    edit: (r) => withIng0(r, ing0({ qty: 1, unit: 'g' })),
    path: 'ingredients[0].contains',
  },
};

describe('recipe properties', () => {
  it('V1 valid recipes validate', () => {
    fc.assert(
      fc.property(validRecipeArb, (r) => {
        const v = validateRecipe(r, FOODS);
        expect(v.errors).toEqual([]);
      }),
      cfg,
    );
  });
  it('V2 a single injected fault gives exactly that code at that path', () => {
    fc.assert(
      fc.property(validRecipeArb, fc.constantFrom(...Object.keys(FAULTS)), (r, code) => {
        const fault = FAULTS[code];
        const v = validateRecipe(deepFreeze(fault?.edit(r)), FOODS);
        expect(v.errors.map((e) => ({ code: e.code, path: e.path }))).toEqual([
          { code, path: fault?.path },
        ]);
      }),
      cfg,
    );
  });
  it('V3 any JSON value never throws, frozen inputs included', () => {
    fc.assert(
      fc.property(
        fc.anything(),
        (x) => typeof validateRecipe(deepFreeze(x), FOODS).ok === 'boolean',
      ),
      cfg,
    );
    fc.assert(
      fc.property(validRecipeArb, (r) => validateRecipe(deepFreeze(r), FOODS).ok),
      cfg,
    );
  });
  it('T1 an unsafe character in a text field gives exactly one badText and never leaks text', () => {
    const paths: [string, (r: RecipeContent, t: string) => unknown][] = [
      ['name', (r, t) => ({ ...r, name: t })],
      ['steps[0]', (r, t) => ({ ...r, steps: [t, ...r.steps.slice(1)] })],
      ['notes', (r, t) => ({ ...r, notes: t })],
      ['source.label', (r, t) => ({ ...r, source: { label: t } })],
      [
        'ingredients[0].name',
        (r, t) => ({
          ...r,
          ingredients: r.ingredients.map((i, k) => (k === 0 ? { ...i, name: t } : i)),
        }),
      ],
    ];
    fc.assert(
      fc.property(
        validRecipeArb,
        fc.constantFrom('\u200b', '\u202e', '\u0000', '\ud800'),
        fc.constantFrom(...paths),
        (r, ch, [path, edit]) => {
          const res = validateRecipe(edit(r, `§${ch}b`), FOODS);
          expect(res.errors).toEqual([{ code: 'badText', path }]);
          expect(JSON.stringify(res)).not.toContain('§');
        },
      ),
      cfg,
    );
  });
  it('G1 grams are linear in qty and bounded on valid content', () => {
    fc.assert(
      fc.property(validRecipeArb, (r) => {
        for (const ing of r.ingredients) {
          const food = ing.foodId === undefined ? undefined : FOODS.get(ing.foodId);
          const g = ingredientGrams(ing, food);
          expect(g === undefined).toBe(ing.qty === null);
          if (g !== undefined && ing.qty !== null) {
            expect(g).toBeLessThanOrEqual(5000);
            const g2 = ingredientGrams({ ...ing, qty: ing.qty * 2 }, food);
            expect(g2).toBeCloseTo(g * 2);
          }
        }
      }),
      cfg,
    );
  });
  it('A1 allergens are the union, order-independent and monotone', () => {
    fc.assert(
      fc.property(validRecipeArb, (r) => {
        const all = recipeContains(r, FOODS);
        const union = new Set(
          r.ingredients.flatMap((i) => [
            ...(i.contains ?? []),
            ...(i.foodId === undefined ? [] : (FOODS.get(i.foodId)?.contains ?? [])),
          ]),
        );
        expect(all).toEqual(SENSITIVITIES.filter((s) => union.has(s)));
        expect(recipeContains({ ingredients: [...r.ingredients].reverse() }, FOODS)).toEqual(all);
        const fewer = recipeContains({ ingredients: r.ingredients.slice(1) }, FOODS);
        for (const s of fewer ?? []) expect(all).toContain(s);
      }),
      cfg,
    );
  });
  it('M1 mapping only adds foodIds, is idempotent and keeps validity', () => {
    fc.assert(
      fc.property(validRecipeArb, (r) => {
        const { content, coverage } = matchIngredients(r, CATALOG, FOODS);
        const strip = (i: Ingredient): unknown => ({ ...i, foodId: undefined });
        content.ingredients.forEach((ing, i) => {
          const orig = r.ingredients[i];
          expect(strip(ing)).toEqual(strip(orig!));
          if (orig?.foodId !== undefined) expect(ing.foodId).toBe(orig.foodId);
        });
        expect(matchIngredients(content, CATALOG, FOODS).content).toEqual(content);
        expect(coverage.mapped + coverage.unmappedPaths.length).toBe(coverage.total);
        expect(validateRecipe(content, FOODS).ok).toBe(true);
      }),
      cfg,
    );
  });
  it('P1 pool dedupes, flags known, stays in bounds, is order-invariant, grams add up', () => {
    const rowsArb = fc.record({
      bank: fc.array(validRecipeArb, { maxLength: 4 }),
      household: fc.array(validRecipeArb, { minLength: 1, maxLength: 4 }),
      links: fc.array(fc.option(fc.nat(3), { nil: undefined }), { minLength: 4, maxLength: 4 }),
    });
    fc.assert(
      fc.property(rowsArb, ({ bank: bc, household: hc, links }) => {
        const bank = bc.map((content, i) => ({ id: `b-${String(i).padStart(3, '0')}`, content }));
        const household = hc.map((content, i) => {
          const target =
            links[i] === undefined ? undefined : bank[links[i] % Math.max(bank.length, 1)];
          return {
            id: `r-${String(i).padStart(3, '0')}`,
            content,
            bankId: target?.id ?? null,
          };
        });
        const a = recipePool({ household, bank }, FOODS);
        const b = recipePool(
          { household: [...household].reverse(), bank: [...bank].reverse() },
          FOODS,
        );
        expect(a).toEqual(b);
        expect(a.skipped).toBe(0);
        const copied = new Set(household.map((h) => h.bankId));
        const ids = a.recipes.map((r) => r.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toHaveLength(household.length + bank.filter((x) => !copied.has(x.id)).length);
        for (const r of a.recipes) {
          expect(r.known).toBe(household.some((h) => h.id === r.id));
          if (!r.known) expect(copied.has(bankIdOf(r.id))).toBe(false);
          expect(r.known).toBe(bankIdOf(r.id) === null);
          expect(r.meals.length).toBeLessThanOrEqual(2);
          expect(r.tags.length).toBeLessThanOrEqual(20);
          expect(r.servings).toBeGreaterThanOrEqual(1);
          expect(r.servings).toBeLessThanOrEqual(RECIPE_BOUNDS.servings.max);
          expect(r.ingredients.length).toBeLessThanOrEqual(RECIPE_BOUNDS.ingredients.max);
          for (const i of r.ingredients) expect(i.grams ?? 0).toBeLessThanOrEqual(5000);
          expect(r.totalMinutes).toBeLessThanOrEqual(RECIPE_BOUNDS.minutes.max);
        }
        for (const r of hc) {
          const s = servingSummary(r, FOODS);
          const total =
            Object.values(s.gramsByCategory).reduce((x, y) => x + y, 0) + s.unverifiedGrams;
          const sum = toPlannerRecipe(
            { id: 'x', content: r, known: true },
            FOODS,
          ).ingredients.reduce((x, i) => x + (i.grams ?? 0), 0);
          expect(total * r.servings).toBeCloseTo(sum, 6);
        }
      }),
      cfg,
    );
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of indexing section */

describe('bankCandidates (027d P5)', () => {
  const nameArb = fc.constantFrom(
    'Arroz de Pato',
    'arroz de pato',
    'Caldo Verde',
    'Açorda',
    'Acorda',
  );
  const bankArb = fc.uniqueArray(
    fc.record({
      id: fc.constantFrom('b-1', 'b-2', 'b-3', 'b-4', 'b-5'),
      content: fc.record({ name: nameArb }),
    }),
    { selector: (b) => b.id, maxLength: 5 },
  );
  const householdArb = fc.array(
    fc.record({
      bankId: fc.option(fc.constantFrom('b-1', 'b-2', 'b-3', 'b-9'), { nil: null }),
      nameKey: nameArb.map(normaliseName),
      archived: fc.boolean(),
    }),
    { maxLength: 5 },
  );
  it('a subset, order-invariant, exactly the uncopied entries with a free name', () => {
    fc.assert(
      fc.property(bankArb, householdArb, (bank, household) => {
        const out = bankCandidates(bank, household);
        expect(out.every((b) => bank.includes(b))).toBe(true);
        const rev = bankCandidates([...bank].reverse(), [...household].reverse());
        expect([...rev].reverse()).toEqual(out);
        for (const b of bank) {
          const copied = household.some((h) => h.bankId === b.id);
          const named = household.some(
            (h) => !h.archived && h.nameKey === normaliseName(b.content.name),
          );
          expect(out.includes(b)).toBe(!copied && !named);
        }
      }),
      cfg,
    );
  });
});

describe('prepareRecipeInput', () => {
  it('is idempotent and never throws, on valid recipes', () => {
    fc.assert(
      fc.property(validRecipeArb, (r) => {
        const once = prepareRecipeInput(r, CATALOG, FOODS);
        expect(prepareRecipeInput(once, CATALOG, FOODS)).toEqual(once);
      }),
      cfg,
    );
  });

  it('never throws on arbitrary input', () => {
    fc.assert(
      fc.property(fc.anything(), (x) => {
        expect(() => prepareRecipeInput(x, CATALOG, FOODS)).not.toThrow();
      }),
      cfg,
    );
  });

  it('exact catalog names with arbitrary contains: never throws, idempotent', () => {
    const ingArb = fc.record({
      key: fc.constant('k'),
      name: fc.constantFrom('Farinha sintetica', 'Leite sintetico', 'sal', 'Livre'),
      qty: fc.oneof(fc.constant(null), fc.integer({ min: 1, max: 5 })),
      unit: fc.constantFrom('g', 'unit'),
      contains: fc.oneof(
        fc.constant(undefined),
        fc.anything(),
        fc.array(fc.constantFrom('gluten', 'milk', 'bogus')),
      ),
    });
    fc.assert(
      fc.property(fc.array(ingArb, { minLength: 1, maxLength: 3 }), (ingredients) => {
        const once = prepareRecipeInput({ ingredients }, CATALOG, FOODS);
        expect(prepareRecipeInput(once, CATALOG, FOODS)).toEqual(once);
      }),
      cfg,
    );
  });

  it.each([5, {}, 'x', null, ['bogus']])(
    'contains = %j on an exact name that cannot link is reported, not rewritten or thrown on',
    (contains) => {
      const base = {
        key: 'f',
        name: 'Farinha sintetica',
        qty: 2,
        unit: 'unit',
        contains,
      };
      const out = prepareRecipeInput({ ingredients: [base] }, CATALOG, FOODS) as {
        ingredients: { contains: unknown }[];
      };
      expect(out.ingredients[0]?.contains).toEqual(contains);
      const doc = {
        v: 1,
        name: 'Receita sintetica r-001',
        servings: 2,
        meals: ['lunch'],
        totalMinutes: 30,
        activeMinutes: 10,
        effort: 'easy',
        equipment: [],
        protein: 'none',
        tags: [],
        ingredients: out.ingredients,
        steps: ['Misturar.'],
      };
      const v = validateRecipe(doc, FOODS);
      expect(v.ok).toBe(false);
      const issue = v.errors.find((e) => e.path.startsWith('ingredients[0].contains'));
      expect(issue?.code).toBe(Array.isArray(contains) ? 'unknownValue' : 'badShape');
    },
  );

  it('normalises CRLF and trims text fields', () => {
    const out = prepareRecipeInput({ name: '  a  ', steps: [' x\r\ny '] }, CATALOG, FOODS);
    expect(out).toEqual({ name: 'a', steps: ['x\ny'] });
  });
});
