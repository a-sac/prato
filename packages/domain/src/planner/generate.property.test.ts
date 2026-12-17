import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deepFreeze, markStrings } from '../../test/arbitraries/plan-rules';
import {
  days,
  eater,
  eaterArb,
  input,
  PLAN,
  plannerInputArb,
  recipe,
  START,
} from '../../test/arbitraries/planner';
import { validRhythmArb } from '../../test/arbitraries/context';
import { daysBetween } from '../dates';
import { RECIPE_PROTEINS } from '../recipes/types';
import { SENSITIVITIES } from '../sensitivities';
import { cellKey } from './cells';
import { checkWeek } from './check';
import { fixedRefusalFor, generateWeek } from './generate';
import { validatePlannerInput } from './validate';
import type { Eater, PlannedMeal, PlannerInput, PlannerRecipe, WeekPlanDraft } from './types';

const run = (inp: PlannerInput): WeekPlanDraft => {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(`invalid input: ${JSON.stringify(r.issues)}`);
  return r.value;
};

const order = (m: PlannedMeal) => `${m.date}:${m.meal === 'lunch' ? '0' : '1'}`;

/** A rich, safe pool: 3+ known recipes eligible for any cell, plus a few new ones. */
const feasibleArb: fc.Arbitrary<PlannerInput> = fc
  .record({
    seed: fc.integer({ min: 0, max: 0xffffffff }),
    maxNew: fc.integer({ min: 0, max: 7 }),
    known: fc.integer({ min: 12, max: 24 }),
    fresh: fc.integer({ min: 0, max: 8 }),
    lunchbox: fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }),
    away: fc.array(fc.constantFrom('none', 'a', 'b'), { minLength: 14, maxLength: 14 }),
    affinity: fc.dictionary(
      fc.integer({ min: 0, max: 30 }).map((i) => `r-${String(i).padStart(3, '0')}`),
      fc.double({ min: 0, max: 1, noNaN: true }),
    ),
  })
  .map(({ seed, maxNew, known, fresh, lunchbox, away, affinity }) => {
    const recipes: PlannerRecipe[] = Array.from({ length: known + fresh }, (_, i) =>
      recipe(`r-${String(i).padStart(3, '0')}`, {
        known: i < known,
        protein: RECIPE_PROTEINS[i % RECIPE_PROTEINS.length] ?? 'none',
        totalMinutes: 5 + (i % 15),
      }),
    );
    const diners = (k: number) => {
      const a = away[k];
      return a === 'a' ? ['m-b'] : a === 'b' ? ['m-a'] : ['m-a', 'm-b'];
    };
    return input({
      seed,
      novelty: { maxNew },
      recipes,
      affinity,
      eaters: [eater('m-a'), eater('m-b')],
      days: days(['m-a', 'm-b'], (i) =>
        lunchbox[i]
          ? { lunch: { diners: ['m-a'], lunchboxes: ['m-b'] }, dinner: { diners: diners(7 + i) } }
          : { lunch: { diners: diners(i) }, dinner: { diners: diners(7 + i) } },
      ),
    });
  });

/**
 * Variety limits, per eater-set (028e, ADR-110): repeats and gaps over fresh cooks, at most 2 fresh
 * cooks of a recipe per eater, one protein per day over the filled meals sharing an eater, except
 * the meals of one cook (a dish and its leftovers, 032a).
 */
function varietyHolds(d: WeekPlanDraft, inp: PlannerInput): boolean {
  const protein = new Map(inp.recipes.map((r) => [r.id, r.protein]));
  const meals = d.meals.filter((m) => m.recipeId !== null);
  const root = (m: PlannedMeal) => m.leftoverOf ?? m.key;
  const counts = new Map<string, number>();
  for (const m of meals) {
    if (m.recipeId === null) continue;
    if (m.leftoverOf === null)
      for (const id of m.eaters) {
        const k = `${m.recipeId}|${id}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    for (const o of meals) {
      if (o === m || root(o) === root(m)) continue;
      if (!o.eaters.some((id) => m.eaters.includes(id))) continue;
      if (
        o.leftoverOf === null &&
        m.leftoverOf === null &&
        o.recipeId === m.recipeId &&
        Math.abs(daysBetween(o.date, m.date)) < 3
      )
        return false;
      const p = protein.get(m.recipeId);
      if (
        o.date === m.date &&
        p !== 'none' &&
        p !== 'legumes' &&
        p === protein.get(o.recipeId ?? '')
      )
        return false;
    }
  }
  return [...counts.values()].every((n) => n <= 2);
}

describe('generateWeek properties (030a)', () => {
  it('G1: every generated week passes checkWeek; G2: same input, same week', () => {
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const d = run(deepFreeze(inp));
        expect(checkWeek(d, inp)).toEqual({ shared: [], personal: {} });
        expect(run(inp)).toEqual(d);
        expect(d.stats.cells).toBe(d.meals.length);
        expect(d.stats.filled).toBe(d.meals.filter((m) => m.recipeId !== null).length);
      }),
      { seed: 301, numRuns: 200 },
    );
  }, 60_000);

  it('G1 also on rich, feasible weeks', () => {
    fc.assert(
      fc.property(feasibleArb, (inp) => {
        expect(checkWeek(run(inp), inp)).toEqual({ shared: [], personal: {} });
      }),
      { seed: 302, numRuns: 200 },
    );
  }, 60_000);

  it('G3: the order of recipes does not matter', () => {
    fc.assert(
      fc.property(
        plannerInputArb.chain((inp) =>
          fc.shuffledSubarray([...inp.recipes], { minLength: inp.recipes.length }).map((rs) => ({
            inp,
            shuffled: { ...inp, recipes: rs },
          })),
        ),
        ({ inp, shuffled }) => {
          expect(run(shuffled)).toEqual(run(inp));
        },
      ),
      { seed: 303, numRuns: 200 },
    );
  }, 60_000);

  it('G4: on feasible weeks the quotas hold with no knownRatio or novelty relax', () => {
    fc.assert(
      fc.property(feasibleArb, (inp) => {
        const d = run(inp);
        expect(d.stats.filled).toBe(d.stats.cells);
        expect(d.stats.known).toBeGreaterThanOrEqual(Math.ceil(0.7 * d.stats.filled));
        expect(d.stats.newDistinct).toBeLessThanOrEqual(inp.novelty.maxNew);
        expect(d.relaxed).not.toContain('knownRatio');
        expect(d.relaxed).not.toContain('novelty');
      }),
      { seed: 304, numRuns: 200 },
    );
  }, 60_000);

  it('G4: generally, no knownRatio relax means the ratio holds, no novelty relax means the cap holds', () => {
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const d = run(inp);
        if (!d.relaxed.includes('knownRatio'))
          expect(d.stats.known).toBeGreaterThanOrEqual(Math.ceil(0.7 * d.stats.filled));
        if (!d.relaxed.includes('novelty'))
          expect(d.stats.newDistinct).toBeLessThanOrEqual(inp.novelty.maxNew);
      }),
      { seed: 305, numRuns: 200 },
    );
  }, 60_000);

  it('G4b (028e2): each member’s codes judge the cells they eat; the week’s judge the whole week', () => {
    fc.assert(
      fc.property(fc.oneof(plannerInputArb, feasibleArb), (inp) => {
        const d = run(inp);
        for (const e of inp.eaters) {
          const codes = d.personal[e.memberId]?.relaxed ?? [];
          const mine = d.meals.filter((m) => m.recipeId !== null && m.eaters.includes(e.memberId));
          const known = mine.filter(
            (m) => inp.recipes.find((r) => r.id === m.recipeId)?.known === true,
          ).length;
          const fresh = new Set(
            mine
              .filter((m) => inp.recipes.find((r) => r.id === m.recipeId)?.known === false)
              .map((m) => m.recipeId),
          ).size;
          if (!codes.includes('knownRatio'))
            expect(known).toBeGreaterThanOrEqual(Math.ceil(0.7 * mine.length));
          if (!codes.includes('novelty')) expect(fresh).toBeLessThanOrEqual(inp.novelty.maxNew);
        }
        // The week doc's codes match `stats` (all placed cells), never a union of members' codes.
        const short = d.stats.known < Math.ceil(0.7 * d.stats.filled);
        expect(d.relaxed.includes('knownRatio')).toBe(short);
      }),
      { seed: 307, numRuns: 200 },
    );
  }, 60_000);

  it('G5: no variety relax means repeat, gap and protein limits hold', () => {
    fc.assert(
      fc.property(fc.oneof(plannerInputArb, feasibleArb), (inp) => {
        const d = run(inp);
        const flagged = d.meals.some((m) => m.why.includes('relaxedVariety'));
        expect(flagged).toBe(d.relaxed.includes('variety'));
        if (!flagged) expect(varietyHolds(d, inp)).toBe(true);
      }),
      { seed: 306, numRuns: 200 },
    );
  }, 60_000);

  it('G6: fixed cells are kept verbatim', () => {
    fc.assert(
      fc.property(
        feasibleArb,
        fc.array(fc.nat(), { maxLength: 6 }),
        fc.integer({ min: 0, max: 0xffffffff }),
        (inp, picks, seed) => {
          const first = run(inp).meals.filter((m) => m.recipeId !== null);
          const chosen = [...new Set(picks.map((i) => first[i % first.length]))].filter(
            (m): m is PlannedMeal => m !== undefined,
          );
          const fixed = chosen.map((m) => ({ key: m.key, recipeId: m.recipeId ?? '' }));
          const d = run({ ...inp, seed, fixed });
          for (const f of fixed) {
            expect(d.meals.find((m) => m.key === f.key)).toMatchObject({
              recipeId: f.recipeId,
              leftoverOf: null,
              why: ['fixed'],
            });
          }
          expect(checkWeek(d, { ...inp, fixed })).toEqual({ shared: [], personal: {} });
        },
      ),
      { seed: 307, numRuns: 150 },
    );
  }, 60_000);

  it('G7: m-b’s private data never shows in meals or in m-a’s personal output beyond the picks', () => {
    let compared = 0;
    fc.assert(
      fc.property(
        plannerInputArb.filter((i) => i.eaters.length === 2),
        eaterArb('m-b'),
        (inp, other) => {
          const marked = {
            ...other,
            rules: other.rules ? markStrings(other.rules, '§', false) : null,
          };
          const variant = { ...inp, eaters: [inp.eaters[0] ?? eater('m-a'), marked] };
          // Marking can push a plan text past 020's length bounds; such inputs are rejected anyway.
          fc.pre(validatePlannerInput(variant).ok);
          const a = run(inp);
          const b = run(variant);
          const json = JSON.stringify({ meals: b.meals, a: b.personal['m-a'], s: b.stats });
          expect(json).not.toContain('§');
          // L7 (032a): the picks include which meals are leftovers of which cook.
          const picks = (d: WeekPlanDraft) =>
            JSON.stringify(d.meals.map((m) => [m.recipeId, m.leftoverOf]));
          if (picks(a) === picks(b)) {
            compared += 1;
            expect(b.meals).toEqual(a.meals);
            expect(b.personal['m-a']).toEqual(a.personal['m-a']);
          }
        },
      ),
      { seed: 308, numRuns: 200 },
    );
    expect(compared).toBeGreaterThan(20);
  }, 60_000);

  it('P1: shared output carries no member data, sensitivity or diet code', () => {
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const d = run(inp);
        for (const m of d.meals) {
          const shared = JSON.stringify({ why: m.why, unfilled: m.unfilled ?? null });
          for (const s of SENSITIVITIES) expect(shared).not.toContain(`"${s}"`);
          for (const id of ['m-a', 'm-b']) expect(shared).not.toContain(id);
          for (const w of ['fitsSlot', 'components', 'ruleProgress', 'noSlot', 'unverified'])
            expect(shared).not.toContain(w);
        }
        const serving = new Set(d.meals.filter((m) => m.recipeId !== null).map((m) => m.key));
        for (const [id, p] of Object.entries(d.personal)) {
          for (const s of p.servings) {
            expect(serving.has(s.key)).toBe(true);
            expect(d.meals.find((m) => m.key === s.key)?.eaters).toContain(id);
          }
        }
      }),
      { seed: 309, numRuns: 200 },
    );
  }, 60_000);

  it('D1: deep-frozen PLAN inputs never throw and outputs are stable', () => {
    const inp = deepFreeze(
      input({
        recipes: Array.from({ length: 30 }, (_, i) =>
          recipe(`r-${String(i).padStart(3, '0')}`, {
            protein: RECIPE_PROTEINS[i % RECIPE_PROTEINS.length] ?? 'none',
          }),
        ),
        eaters: [eater('m-a', { rules: PLAN }), eater('m-b', { rules: PLAN })],
      }),
    );
    const d = run(inp);
    expect(run(inp)).toEqual(d);
    expect(d.meals.map(order)).toEqual([...d.meals.map(order)].sort());
  }, 60_000);

  it('a fixed meal refused only by m-b private data shows m-a nothing but othersCell', () => {
    fc.assert(
      fc.property(
        fc.record({
          day: fc.integer({ min: 0, max: 6 }),
          allergen: fc.constantFrom(...SENSITIVITIES),
          level: fc.constantFrom('allergy' as const, 'strict' as const),
          safeFixed: fc.boolean(),
          seed: fc.integer({ min: 0, max: 0xffffffff }),
        }),
        ({ day, allergen, level, safeFixed, seed }) => {
          const date = days()[day]?.date ?? '2027-01-04';
          const box = cellKey(date, 'lunch', 'lunchbox', 'm-b');
          const home = cellKey(date, 'dinner', 'shared', 'all');
          const inp = input({
            seed,
            recipes: [
              recipe('r-bad', { contains: [allergen] }),
              ...Array.from({ length: 6 }, (_, i) => recipe(`r-${String(i).padStart(3, '0')}`)),
            ],
            eaters: [eater('m-a'), eater('m-b', { sensitivities: [{ id: allergen, level }] })],
            days: days(['m-a', 'm-b'], (i) =>
              i === day ? { lunch: { diners: ['m-a'], lunchboxes: ['m-b'] } } : {},
            ),
            fixed: [
              ...(safeFixed ? [{ key: home, recipeId: 'r-000' }] : []),
              { key: box, recipeId: 'r-bad' },
            ],
          });
          const r = generateWeek(inp);
          expect(r.ok).toBe(false);
          if (r.ok || r.error !== 'fixedViolates') throw new Error('expected a fixed refusal');
          expect(r.issues).toEqual([]);
          const mA = fixedRefusalFor(r, 'm-a');
          expect(mA).toEqual([{ code: 'othersCell', path: '' }]);
          const leaked = JSON.stringify(mA);
          expect(leaked).not.toContain('fixed[');
          expect(leaked).not.toContain('m-b');
          expect(leaked).not.toContain(date);
          const idx = safeFixed ? 1 : 0;
          expect(fixedRefusalFor(r, 'm-b')).toEqual([
            { code: 'fixedViolates', path: `fixed[${String(idx)}]` },
          ]);
        },
      ),
      { seed: 302, numRuns: 100 },
    );
  });
});

describe('stableDraws (028g sample, ADR-110)', () => {
  /** Rich weeks under every rhythm, so leftover groups (and their zero-option case) are covered. */
  const stableArb = fc
    .tuple(fc.oneof(plannerInputArb, feasibleArb), validRhythmArb, fc.boolean())
    .map(([inp, rhythm, keep]): PlannerInput => ({
      ...inp,
      household: keep ? inp.household : { ...inp.household, rhythm },
      stableDraws: true,
    }));

  it('S1: removing recipes the week never places leaves every meal unchanged', () => {
    fc.assert(
      fc.property(stableArb, fc.array(fc.boolean(), { maxLength: 40 }), (inp, mask) => {
        const a = run(inp);
        expect(checkWeek(a, inp)).toEqual({ shared: [], personal: {} });
        const used = new Set(a.meals.flatMap((m) => (m.recipeId === null ? [] : [m.recipeId])));
        const unused = inp.recipes.filter((r) => !used.has(r.id));
        const drop = new Set(unused.filter((_, i) => mask[i] ?? true).map((r) => r.id));
        fc.pre(drop.size > 0);
        const b = run({ ...inp, recipes: inp.recipes.filter((r) => !drop.has(r.id)) });
        expect(b.meals).toEqual(a.meals);
      }),
      { seed: 2801, numRuns: 400 },
    );
  }, 120_000);

  it('S2: without the option the shared stream is kept (generate unchanged)', () => {
    fc.assert(
      fc.property(feasibleArb, (inp) => {
        expect(run({ ...inp, stableDraws: false })).toEqual(run(inp));
      }),
      { seed: 2803, numRuns: 50 },
    );
  });
});

describe.each([
  ['m-a', 'm-b'],
  ['m-b', 'm-a'],
] as const)(
  'shared tier first (028e2, ADR-110): %s’s change on a dish only their own cells can hold never moves %s',
  (owner, other) => {
    const MEALS = ['lunch', 'dinner'] as const;
    const PROTEINS = ['fish', 'poultry', 'eggs', 'redMeat', 'pork', 'seafood'] as const;
    const twinArb = fc.record({
      seed: fc.integer({ min: 0, max: 0xffffffff }),
      ownSlot: fc.constantFrom(...MEALS),
      ownHome: fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }),
      rest: fc.array(fc.constantFrom('shared', 'owner', 'other', 'none'), {
        minLength: 7,
        maxLength: 7,
      }),
      rhythm: validRhythmArb,
      leftovers: fc.boolean(),
      stable: fc.boolean(),
      maxNew: fc.integer({ min: 0, max: 3 }),
      target: fc.integer({ min: 0, max: 5 }),
      change: fc.constantFrom('love', 'like', 'allergy', 'blocked', 'carry'),
      // 032e: the owner's own Monday cell is a carried leftover of their own cook the day before
      // (in both twins, or for `change: 'carry'` in the second twin only), of a dish `r-b*`.
      carry: fc.boolean(),
      carryDish: fc.integer({ min: 0, max: 3 }),
    });

    it('the other’s cells and personal output stay byte-identical', () => {
      let moved = 0;
      let shared = 0;
      fc.assert(
        fc.property(twinArb, (t) => {
          const restSlot = t.ownSlot === 'lunch' ? 'dinner' : 'lunch';
          // Own-slot dishes fit only the slot the owner always eats alone; the rest fit the other
          // slot or both. Real proteins, so variety links cells; milk only in own-slot dishes.
          const recipes: PlannerRecipe[] = [
            ...Array.from({ length: 6 }, (_, i) =>
              recipe(`r-o${String(i)}`, {
                meals: [t.ownSlot],
                protein: PROTEINS[i % PROTEINS.length] ?? 'none',
                contains: i % 2 === 0 ? ['milk'] : [],
              }),
            ),
            ...Array.from({ length: 6 }, (_, i) =>
              recipe(`r-r${String(i)}`, {
                meals: [restSlot],
                protein: PROTEINS[(i + 1) % PROTEINS.length] ?? 'none',
                known: i < 5,
              }),
            ),
            ...Array.from({ length: 4 }, (_, i) =>
              recipe(`r-b${String(i)}`, {
                protein: PROTEINS[(i + 2) % PROTEINS.length] ?? 'none',
                known: i < 3,
              }),
            ),
          ];
          const target = `r-o${String(t.target)}`;
          const cellOf = (k: 'shared' | 'owner' | 'other' | 'none') =>
            k === 'shared'
              ? { diners: ['m-a', 'm-b'] }
              : k === 'owner'
                ? { diners: [owner], out: [other] }
                : k === 'other'
                  ? { diners: [other], out: [owner] }
                  : { diners: [] };
          // A carried leftover needs its eater to accept leftovers (else it is refused).
          const carrying = t.leftovers && (t.carry || t.change === 'carry');
          const week = days(['m-a', 'm-b'], (i) => ({
            [t.ownSlot]: t.ownHome[i] || (i === 0 && carrying) ? cellOf('owner') : cellOf('none'),
            [restSlot]: cellOf(t.rest[i] ?? 'none'),
          }));
          const ROOT = cellKey('2027-01-03', 'dinner', 'individual', owner);
          const OWN0 = cellKey(START, t.ownSlot, 'individual', owner);
          const dish = `r-b${String(t.carryDish)}`;
          const carried = {
            carryIn: [
              {
                key: ROOT,
                date: '2027-01-03',
                meal: 'dinner' as const,
                eaters: [owner],
                recipeId: dish,
              },
            ],
            fixed: [{ key: OWN0, recipeId: dish, leftoverOf: ROOT }],
          };
          const twin = (
            ownerOver: Partial<Eater>,
            affinity: PlannerInput['affinity'],
            carry = carrying && t.change !== 'carry',
          ) =>
            run(
              input({
                seed: t.seed,
                days: week,
                recipes,
                affinity,
                stableDraws: t.stable,
                novelty: { maxNew: t.maxNew },
                household: { equipment: ['oven', 'microwave'], rhythm: t.rhythm },
                eaters: [
                  eater(owner, { acceptsLeftovers: t.leftovers, ...ownerOver }),
                  eater(other, { acceptsLeftovers: t.leftovers }),
                ].sort((x, y) => (x.memberId < y.memberId ? -1 : 1)),
                ...(carry ? carried : {}),
              }),
            );
          const before = twin({}, {});
          // 032c S4 (accepted residual): with no carry, the owner's open cell may be planned as a
          // leftover of a shared cook; that is the hidden-lunch-box case, not a carry-in channel.
          if (t.change === 'carry' && carrying) {
            const own0 = before.meals.find((m) => m.key === OWN0);
            fc.pre(!own0?.leftoverOf?.includes(':shared:'));
          }
          const rating = t.change === 'love' ? 1 : 0.5;
          const after =
            t.change === 'allergy'
              ? twin({ sensitivities: [{ id: 'milk', level: 'allergy' }] }, {})
              : t.change === 'blocked'
                ? twin({ blocked: [target] }, {})
                : t.change === 'carry'
                  ? twin({}, {}, carrying)
                  : twin({ affinity: { [target]: rating } }, { [target]: rating / 2 });
          const seen = (d: WeekPlanDraft) =>
            JSON.stringify({
              meals: d.meals.filter((m) => m.eaters.includes(other)),
              personal: d.personal[other],
            });
          const own = (d: WeekPlanDraft) =>
            JSON.stringify(d.meals.filter((m) => m.eaters.join() === owner));
          expect(seen(after)).toBe(seen(before));
          if (own(after) !== own(before)) moved += 1;
          if (before.meals.some((m) => m.kind === 'shared' && m.recipeId !== null)) shared += 1;
        }),
        { seed: owner === 'm-a' ? 2804 : 2805, numRuns: 400 },
      );
      // Not vacuous: the change moves the owner's own cells, next to filled shared cells.
      expect(moved).toBeGreaterThan(100);
      expect(shared).toBeGreaterThan(300);
    }, 60_000);
  },
);

describe('maxNew household-wide (028e2, ADR-109)', () => {
  it('under strict with no fixed meals, the week holds at most maxNew distinct new dishes', () => {
    fc.assert(
      fc.property(fc.oneof(plannerInputArb, feasibleArb), (inp) => {
        const strict = { ...inp, fixed: [], novelty: { maxNew: inp.novelty.maxNew, strict: true } };
        expect(run(strict).stats.newDistinct).toBeLessThanOrEqual(inp.novelty.maxNew);
      }),
      { seed: 2806, numRuns: 200 },
    );
  }, 60_000);
});
