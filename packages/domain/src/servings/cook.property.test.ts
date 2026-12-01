import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cookRecipeArb, RUNS, servedArb } from '../../test/arbitraries/servings';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { cookQuantities, groceryLines, servingIngredients, type ServedPart } from './cook';

const OPTS = { numRuns: RUNS, seed: 31_006 } as const;
const scaleArb = fc.constantFrom(0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3);

describe('per-person ingredients (S1)', () => {
  it('are non-decreasing in the scale; "q.b." passes through', () => {
    fc.assert(
      fc.property(cookRecipeArb, scaleArb, scaleArb, (recipe, a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        const x = servingIngredients(recipe, lo);
        const y = servingIngredients(recipe, hi);
        x.forEach((l, i) => {
          const src = recipe.ingredients[i];
          if (src?.qty === null) expect(l.qty).toBeNull();
          else expect(l.qty).toBeLessThanOrEqual(y[i]?.qty ?? -1);
        });
      }),
      OPTS,
    );
  });
});

describe('cookQuantities (AC6, S1, S4)', () => {
  it('totals are the sum of servings: raw = Σ s·qty/servings, servings = Σ s', () => {
    fc.assert(
      fc.property(cookRecipeArb, fc.array(servedArb, { maxLength: 6 }), (recipe, served) => {
        const c = cookQuantities(deepFreeze(recipe), deepFreeze(served));
        expect(c.servings).toBeCloseTo(
          served.reduce((a, s) => a + s.scale, 0),
          9,
        );
        c.ingredients.forEach((l, i) => {
          const src = recipe.ingredients[i];
          expect(l.key).toBe(src?.key);
          if (src?.qty == null) {
            expect(l).toMatchObject({ raw: null, qty: null });
            return;
          }
          const q = src.qty;
          const sum = served.reduce((a, s) => a + (s.scale * q) / recipe.servings, 0);
          expect(Math.abs((l.raw ?? NaN) - sum)).toBeLessThanOrEqual(1e-9);
        });
        for (const l of c.components) {
          const sum = served
            .flatMap((s) => s.components)
            .filter((x) => x.foodId === l.foodId && x.unit === l.unit)
            .reduce((a, x) => a + x.qty, 0);
          expect(Math.abs(l.raw - sum)).toBeLessThanOrEqual(1e-9);
        }
        const keys = new Set(c.components.map((l) => `${l.foodId}:${l.unit}`));
        expect(keys.size).toBe(c.components.length);
      }),
      OPTS,
    );
  });

  it('is non-decreasing in each scale and when an eater is added', () => {
    fc.assert(
      fc.property(
        cookRecipeArb,
        fc.array(servedArb, { minLength: 1, maxLength: 4 }),
        fc.nat(),
        scaleArb,
        servedArb,
        (recipe, served, at, bigger, extra) => {
          const i = at % served.length;
          const base = served[i];
          if (!base || bigger < base.scale) return;
          const grown: ServedPart[] = served.map((s, j) => (j === i ? { ...s, scale: bigger } : s));
          const before = cookQuantities(recipe, served);
          for (const after of [
            cookQuantities(recipe, grown),
            cookQuantities(recipe, [...served, extra]),
          ]) {
            before.ingredients.forEach((l, k) => {
              const a = after.ingredients[k];
              if (l.qty === null) return;
              expect(l.qty).toBeLessThanOrEqual(a?.qty ?? -1);
              expect(l.raw ?? 0).toBeLessThanOrEqual((a?.raw ?? -1) + 1e-9);
            });
          }
        },
      ),
      OPTS,
    );
  });

  it('groceryLines carry raw amounts only, never a member', () => {
    fc.assert(
      fc.property(cookRecipeArb, fc.array(servedArb, { maxLength: 4 }), (recipe, served) => {
        const lines = groceryLines(recipe, served);
        const c = cookQuantities(recipe, served);
        expect(lines.filter((l) => l.source === 'ingredient').map((l) => l.raw)).toEqual(
          c.ingredients.map((l) => l.raw),
        );
        expect(lines.filter((l) => l.source === 'component').map((l) => l.raw)).toEqual(
          c.components.map((l) => l.raw),
        );
        for (const l of lines) {
          expect(Object.keys(l)).not.toContain('memberId');
          expect(Object.keys(l)).not.toContain('qty');
        }
      }),
      OPTS,
    );
  });
});
