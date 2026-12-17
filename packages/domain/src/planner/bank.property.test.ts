// 027d (ADR-109): bank refs in the planner under `novelty.strict`. P1–P4, P7, P8 of the spec's
// test plan; P5 lives with the recipe properties, P2's loader half and P6 with the week ones.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { markStrings } from '../../test/arbitraries/plan-rules';
import { days, eater, input, plannerInputArb, recipe } from '../../test/arbitraries/planner';
import { bankIdOf, bankRef } from '../recipes/pool';
import { RECIPE_PROTEINS } from '../recipes/types';
import { PLANNER_BOUNDS, PLANNER_QUOTAS } from './bounds';
import { mealCells } from './cells';
import { checkWeek } from './check';
import { eligible, fitFor, prepareEaters } from './eligible';
import { generateWeek } from './generate';
import type { PlannerInput, PlannerRecipe, WeekPlanDraft } from './types';
import { validatePlannerInput } from './validate';
import fixture from './bank-p8-twin.fixture.json';

const RUNS = { numRuns: 200 } as const;

const run = (inp: PlannerInput): WeekPlanDraft => {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r.issues)}`);
  return r.value;
};

/** Unknown recipes become bank refs (`bank:r-00i`); blocked ids follow the rename. */
const withBank = (inp: PlannerInput, strict = true): PlannerInput => {
  const rename = (id: string) => {
    const r = inp.recipes.find((x) => x.id === id);
    return r && !r.known ? bankRef(id) : id;
  };
  return {
    ...inp,
    recipes: inp.recipes.map((r) => (r.known ? r : { ...r, id: rename(r.id) })),
    eaters: inp.eaters.map((e) => ({ ...e, blocked: e.blocked.map(rename) })),
    novelty: { ...inp.novelty, strict },
  };
};

const bankInputArb = plannerInputArb.map((inp) => withBank(inp));

/** Safe recipes (any cell, no eater rules) with a few fixed meals, some of them new dishes. */
const fixedArb: fc.Arbitrary<PlannerInput> = fc
  .record({
    seed: fc.integer({ min: 0, max: 0xffffffff }),
    maxNew: fc.integer({ min: 0, max: 7 }),
    known: fc.integer({ min: 3, max: 12 }),
    fresh: fc.integer({ min: 0, max: 8 }),
    lunchbox: fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }),
    fixed: fc.uniqueArray(fc.tuple(fc.nat(13), fc.nat(19)), {
      maxLength: 4,
      selector: ([c]) => c,
    }),
  })
  .map(({ seed, maxNew, known, fresh, lunchbox, fixed }) => {
    const recipes: PlannerRecipe[] = Array.from({ length: known + fresh }, (_, i) => {
      const id = `r-${String(i).padStart(3, '0')}`;
      return recipe(i < known ? id : bankRef(id), {
        known: i < known,
        protein: RECIPE_PROTEINS[i % RECIPE_PROTEINS.length] ?? 'none',
      });
    });
    const base = input({
      seed,
      novelty: { maxNew, strict: true },
      recipes,
      eaters: [eater('m-a'), eater('m-b')],
      days: days(['m-a', 'm-b'], (i) =>
        lunchbox[i] ? { lunch: { diners: ['m-a'], lunchboxes: ['m-b'] } } : {},
      ),
    });
    const cells = mealCells(base.days).filter((c) => c.kind === 'shared');
    return {
      ...base,
      fixed: fixed.flatMap(([c, r]) => {
        const cell = cells[c % Math.max(cells.length, 1)];
        const rec = recipes[r % recipes.length];
        return cell && rec ? [{ key: cell.key, recipeId: rec.id }] : [];
      }),
    };
  });

describe('027d planner with bank refs (strict novelty)', () => {
  it('validates the optional `strict` flag', () => {
    const ok = input({ novelty: { maxNew: 2, strict: true } });
    expect(validatePlannerInput(ok).ok).toBe(true);
    const bad = { ...ok, novelty: { maxNew: 2, strict: 'yes' } };
    expect(validatePlannerInput(bad).errors).toEqual([
      { code: 'badShape', path: 'novelty.strict' },
    ]);
  });

  it('P1 quota: new dishes never exceed maxNew, novelty never relaxes, knownRatio unchanged', () => {
    let picked = 0;
    const noFixed = fixedArb.map((inp) => ({ ...inp, fixed: [] }));
    fc.assert(
      fc.property(fc.oneof(bankInputArb, noFixed), (inp) => {
        const d = run(inp);
        expect(d.stats.newDistinct).toBeLessThanOrEqual(inp.novelty.maxNew);
        if (inp.novelty.maxNew === 0) expect(d.stats.newDistinct).toBe(0);
        if (d.stats.newDistinct > 0) picked += 1;
        expect(d.relaxed).not.toContain('novelty');
        for (const m of d.meals) expect(m.why).not.toContain('relaxedNovelty');
        const short = d.stats.known < Math.ceil(PLANNER_QUOTAS.knownShare * d.stats.filled);
        expect(d.relaxed.includes('knownRatio')).toBe(short);
      }),
      RUNS,
    );
    expect(picked).toBeGreaterThan(20);
  }, 60_000);

  it('P1 quota with fixed meals: fixed new dishes count first, picks never add beyond', () => {
    let withFixedNew = 0;
    fc.assert(
      fc.property(fixedArb, (inp) => {
        const r = generateWeek(inp);
        fc.pre(r.ok);
        const d = r.value;
        const fixedNew = new Set(
          inp.fixed.map((f) => f.recipeId).filter((id) => bankIdOf(id) !== null),
        ).size;
        if (fixedNew > 0) withFixedNew += 1;
        expect(d.stats.newDistinct).toBeLessThanOrEqual(Math.max(inp.novelty.maxNew, fixedNew));
        for (const m of d.meals) expect(m.why).not.toContain('relaxedNovelty');
        const short = d.stats.known < Math.ceil(PLANNER_QUOTAS.knownShare * d.stats.filled);
        expect(d.relaxed.includes('knownRatio')).toBe(short);
      }),
      RUNS,
    );
    expect(withFixedNew).toBeGreaterThan(20);
  }, 60_000);

  it('P2 placement: picked refs only on shared cells, never in personal meals', () => {
    fc.assert(
      fc.property(fc.oneof(bankInputArb, fixedArb), (inp) => {
        const r = generateWeek(inp);
        fc.pre(r.ok);
        for (const m of r.value.meals)
          if (m.recipeId !== null && bankIdOf(m.recipeId) !== null) expect(m.kind).toBe('shared');
        for (const p of Object.values(r.value.personal))
          for (const m of p.meals)
            expect(m.recipeId === null || bankIdOf(m.recipeId) === null).toBe(true);
      }),
      RUNS,
    );
  }, 60_000);

  it('a cell with no eligible known dish and the quota full stays noEligibleRecipe', () => {
    const inp = input({
      novelty: { maxNew: 1, strict: true },
      eaters: [eater('m-a'), eater('m-b')],
      recipes: [
        recipe('r-001', { meals: ['dinner'] }),
        recipe(bankRef('b-1'), { known: false, meals: ['lunch'], protein: 'fish' }),
        recipe(bankRef('b-2'), { known: false, meals: ['lunch'], protein: 'eggs' }),
      ],
    });
    const d = run(inp);
    const lunches = d.meals.filter((m) => m.meal === 'lunch');
    const ids = new Set(lunches.flatMap((m) => (m.recipeId === null ? [] : [m.recipeId])));
    expect(ids.size).toBe(1);
    expect(d.stats.newDistinct).toBe(1);
    expect(d.relaxed).not.toContain('novelty');
    // Quota full from the start: every lunch stays unfilled, as today with no candidate.
    const none = run({ ...inp, novelty: { maxNew: 0, strict: true } });
    for (const m of none.meals.filter((x) => x.meal === 'lunch'))
      expect(m.unfilled).toBe('noEligibleRecipe');
    expect(none.stats.newDistinct).toBe(0);
    // Without `strict` the ladder relaxes novelty and fills those lunches, as today.
    const loose = run({ ...inp, novelty: { maxNew: 0 } });
    expect(loose.stats.newDistinct).toBeGreaterThan(0);
    expect(loose.relaxed).toContain('novelty');
  });

  it('P3 identical rules: a ref and its household twin are judged the same', () => {
    fc.assert(
      fc.property(plannerInputArb, fc.nat(), (base, pick) => {
        fc.pre(base.recipes.length > 0);
        const src = base.recipes[pick % base.recipes.length];
        if (!src) return;
        const known: PlannerRecipe = { ...src, id: 'twin-0000', known: true };
        const ref: PlannerRecipe = { ...src, id: bankRef('twin-0000'), known: false };
        const prepared = prepareEaters(base);
        for (const c of mealCells(base.days)) {
          expect(eligible(ref, c, prepared, base.household)).toEqual(
            eligible(known, c, prepared, base.household),
          );
          for (const p of prepared)
            expect(fitFor(p, ref, c.date, c.meal)).toEqual(fitFor(p, known, c.date, c.meal));
        }
        const week = (id: string) =>
          mealCells(base.days).map((c) => ({ ...c, recipeId: id, leftoverOf: null }));
        expect(checkWeek({ meals: week(ref.id) }, { ...base, recipes: [ref] })).toEqual(
          checkWeek({ meals: week(known.id) }, { ...base, recipes: [known] }),
        );
      }),
      RUNS,
    );
  }, 60_000);

  it('P4 strict false or absent is byte-identical; strict without new dishes too', () => {
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const today = JSON.stringify(generateWeek(inp));
        const off = { ...inp, novelty: { maxNew: inp.novelty.maxNew, strict: false } };
        expect(JSON.stringify(generateWeek(off))).toBe(today);
        const allKnown = { ...inp, recipes: inp.recipes.map((r) => ({ ...r, known: true })) };
        const strictKnown = { ...allKnown, novelty: { ...allKnown.novelty, strict: true } };
        expect(JSON.stringify(generateWeek(strictKnown))).toBe(
          JSON.stringify(generateWeek(allKnown)),
        );
      }),
      RUNS,
    );
  }, 60_000);

  it('P7 deterministic and invariant to recipe (bank) order', () => {
    fc.assert(
      fc.property(bankInputArb, (inp) => {
        const a = JSON.stringify(generateWeek(inp));
        expect(JSON.stringify(generateWeek(inp))).toBe(a);
        const reversed = { ...inp, recipes: [...inp.recipes].reverse() };
        expect(JSON.stringify(generateWeek(reversed))).toBe(a);
      }),
      RUNS,
    );
  }, 60_000);

  // The twin differs from the original only in m-b's private strings, yet those strings (incl.
  // `foodId`) legitimately steer the household picks through m-b's rules. A pick is the recipe and,
  // since 032a, which meal is a leftover of which cook (G7 compares the same). Only when the picks
  // agree must the whole household part be identical.
  const checkTwin = (inp: PlannerInput): void => {
    const [first, other] = inp.eaters;
    fc.pre(other?.rules != null && first !== undefined);
    const variant = {
      ...inp,
      eaters: [first, { ...other, rules: markStrings(other.rules, '§', false) }],
    };
    fc.pre(validatePlannerInput(variant).ok);
    const a = run(inp);
    const b = run(variant);
    expect(JSON.stringify({ meals: b.meals, s: b.stats, r: b.relaxed })).not.toContain('§');
    for (const p of Object.values(b.personal))
      for (const m of p.meals)
        expect(m.recipeId === null || bankIdOf(m.recipeId) === null).toBe(true);
    const picks = (d: WeekPlanDraft) =>
      JSON.stringify(d.meals.map((m) => [m.recipeId, m.leftoverOf]));
    if (picks(a) === picks(b)) expect(b.meals).toEqual(a.meals);
  };

  it("P8 twin: one eater's private strings never reach the household part, no ref in personal", () => {
    fc.assert(fc.property(bankInputArb, checkTwin), RUNS);
  }, 60_000);

  it('P8 twin regression (seed -984020356): same recipes but a different leftover plan is not a leak', () => {
    // Shrunk counterexample: m-b's marked rules (via `foodId`) turn the lunchbox leftover of the
    // first dinner into a freshly cooked pick of the same recipe.
    const inp = fixture as unknown as PlannerInput;
    fc.assert(fc.property(fc.constant(inp), checkTwin), { numRuns: 1 });
  });

  it('a full household plus the whole bank fits the planner bounds and stays fast', () => {
    expect(800 + 160).toBeLessThanOrEqual(PLANNER_BOUNDS.maxRecipes);
    const recipes = Array.from({ length: 960 }, (_, i) => {
      const id = `r-${String(i).padStart(4, '0')}`;
      return recipe(i < 800 ? id : bankRef(id), {
        known: i < 800,
        protein: RECIPE_PROTEINS[i % RECIPE_PROTEINS.length] ?? 'none',
      });
    });
    const inp = input({ recipes, novelty: { maxNew: 2, strict: true } });
    const t = Date.now();
    const d = run(inp);
    expect(Date.now() - t).toBeLessThan(10_000);
    expect(d.stats.newDistinct).toBeLessThanOrEqual(2);
  }, 30_000);
});
