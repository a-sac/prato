/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes of equal-length arrays */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FOODS, CATALOG, validRecipeArb } from '../../test/arbitraries/recipes';
import { SENSITIVITIES } from '../sensitivities';
import { recipeContains } from './allergens';
import { ingredientGrams } from './grams';
import { matchIngredients } from './mapping';
import { recipePool, toPlannerRecipe } from './pool';
import { servingSummary } from './summary';
import type { Ingredient } from './types';
import { validateRecipe } from './validate';

const cfg = { numRuns: 200, seed: 26 };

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
  it('V3 any JSON value never throws', () => {
    fc.assert(
      fc.property(fc.anything(), (x) => typeof validateRecipe(x, FOODS).ok === 'boolean'),
      cfg,
    );
  });
  it('T1 an unsafe character in a text field gives exactly one badText', () => {
    fc.assert(
      fc.property(validRecipeArb, fc.constantFrom('​', '‮', '\u0000', '\ud800'), (r, ch) => {
        const e = validateRecipe({ ...r, name: `a${ch}b` }, FOODS).errors;
        expect(e).toEqual([{ code: 'badText', path: 'name' }]);
      }),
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
        for (const s of fewer) expect(all).toContain(s);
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
  it('P1 pool is order-invariant, per-serving grams add up', () => {
    fc.assert(
      fc.property(fc.array(validRecipeArb, { minLength: 1, maxLength: 4 }), (rs) => {
        const household = rs.map((content, i) => ({
          id: `r-${String(i).padStart(3, '0')}`,
          content,
        }));
        const a = recipePool({ household, bank: [] }, FOODS);
        const b = recipePool({ household: [...household].reverse(), bank: [] }, FOODS);
        expect(a).toEqual(b);
        expect(a.skipped).toBe(0);
        for (const r of a.recipes) expect(r.known).toBe(true);
        for (const r of rs) {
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
