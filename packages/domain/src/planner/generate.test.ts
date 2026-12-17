import { describe, expect, it } from 'vitest';
import { days, eater, input as baseInput, PLAN, recipe } from '../../test/arbitraries/planner';
import type { PlanRulesContent } from '../plan-rules/types';
import { checkWeek, isWeekValid } from './check';
import { fixedRefusalFor, generateWeek } from './generate';
import {
  DIET_WHY,
  type Eater,
  RELAX_CODES,
  SHARED_WHY,
  type PlannedMeal,
  type PlannerInput,
  type PlannerRecipe,
  type WeekPlanDraft,
} from './types';

/** Eaters without a plan unless a test says otherwise (PLAN only fits the default recipe at lunch). */
const input = (o: Partial<PlannerInput> = {}): PlannerInput =>
  baseInput({ eaters: [eater('m-a'), eater('m-b')], ...o });

/** Nobody accepts leftovers: 030a's behaviour (every cell cooked fresh). */
const DECLINE = [
  eater('m-a', { acceptsLeftovers: false }),
  eater('m-b', { acceptsLeftovers: false }),
];

const PROTEINS = ['fish', 'poultry', 'eggs', 'redMeat', 'pork', 'dairy', 'seafood'] as const;

/** `n` known recipes with no plan math in play, cycling through proteins. */
function pool(n: number, o: (i: number) => Partial<PlannerRecipe> = () => ({})): PlannerRecipe[] {
  return Array.from({ length: n }, (_, i) =>
    recipe(`r-${String(i).padStart(3, '0')}`, {
      protein: PROTEINS[i % PROTEINS.length] ?? 'none',
      ...o(i),
    }),
  );
}

function draft(inp: PlannerInput): WeekPlanDraft {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(`invalid: ${JSON.stringify(r.issues)}`);
  expect(isWeekValid(checkWeek(r.value, inp))).toBe(true);
  return r.value;
}

const filled = (d: WeekPlanDraft): PlannedMeal[] => d.meals.filter((m) => m.recipeId !== null);

/** Only Monday's meals are at home (others out), for small, readable weeks. */
const mondayOnly = (members: readonly string[], meals: readonly ('lunch' | 'dinner')[]) =>
  days(members, (i) => ({
    lunch: { diners: i === 0 && meals.includes('lunch') ? members : [] },
    dinner: { diners: i === 0 && meals.includes('dinner') ? members : [] },
  }));

describe('generateWeek (030a)', () => {
  it('rejects invalid input with issues, never throws', () => {
    const r = generateWeek({ ...input(), start: '2027-01-05' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe('invalid');
      expect(r.issues?.[0]?.code).toBe('badDate');
    }
    const bad: unknown = JSON.parse('null');
    expect(generateWeek(bad as PlannerInput).ok).toBe(false);
  });

  it('fills every cell of a rich pool with a valid, mostly known week', () => {
    const recipes = [...pool(20), ...pool(5, () => ({ known: false })).map(renamed('n'))];
    const d = draft(input({ recipes, eaters: [eater('m-a'), eater('m-b')] }));
    expect(d.stats.cells).toBe(14);
    expect(d.stats.filled).toBe(14);
    expect(d.stats.newDistinct).toBeLessThanOrEqual(2);
    expect(d.stats.known).toBeGreaterThanOrEqual(Math.ceil(0.7 * 14));
    expect(d.relaxed).toEqual([]);
    for (const m of d.meals) {
      expect(m.cooksFor).toEqual([m.key]);
      expect(m.leftoverOf).toBeNull();
      expect(m.why.length).toBeGreaterThan(0);
      expect(m.why.length).toBeLessThanOrEqual(3);
      for (const w of m.why) expect(SHARED_WHY).toContain(w);
    }
  });

  it('an allergy excludes the only fish dish at shared dinners, not at the other member’s own lunch', () => {
    const recipes = [
      recipe('r-fish', { protein: 'fish', contains: ['fish'] }),
      ...pool(14, (i) => ({ protein: PROTEINS[1 + (i % 6)] ?? 'none' })),
    ];
    const inp = input({
      recipes,
      affinity: { 'r-fish': 0.5 },
      days: days(['m-a', 'm-b'], () => ({ lunch: { diners: ['m-a'] } })),
      eaters: [
        eater('m-a', { affinity: { 'r-fish': 1 } }),
        eater('m-b', { sensitivities: [{ id: 'fish', level: 'allergy' }] }),
      ],
    });
    const d = draft(inp);
    const fish = filled(d).filter((m) => m.recipeId === 'r-fish');
    expect(fish.length).toBeGreaterThan(0);
    for (const m of fish) {
      expect(m.meal).toBe('lunch');
      expect(m.kind).toBe('individual');
    }
  });

  it('single-eater cells (lone diner, lunchbox) rank by their eater’s own taste, never the mean (028e, ADR-110)', () => {
    const recipes = pool(6);
    const target = recipes[2]?.id ?? '';
    // A eats alone (B out) at Monday lunch and dinner and takes a lunchbox on Tuesday. No shared
    // cell, so nothing B may steer (the ADR-110 residual) can reach A's cells through variety.
    const week = days(['m-a', 'm-b'], (i) => ({
      lunch:
        i === 0
          ? { diners: ['m-a'], out: ['m-b'] }
          : i === 1
            ? { diners: [], lunchboxes: ['m-a'], out: ['m-b'], cook: null, minutes: 0 }
            : { diners: [] },
      dinner: { diners: i === 0 ? ['m-a'] : [], out: i === 0 ? ['m-b'] : [] },
    }));
    const solo = (d: WeekPlanDraft) =>
      d.meals.filter((m) => m.kind !== 'shared' && m.eaters.join() === 'm-a');
    const run = (seed: number, bLoves: boolean, aLoves = false) =>
      draft(
        input({
          seed,
          recipes,
          days: week,
          affinity:
            (bLoves ? 0.5 : 0) + (aLoves ? 0.5 : 0) > 0
              ? { [target]: (bLoves ? 0.5 : 0) + (aLoves ? 0.5 : 0) }
              : {},
          eaters: [
            eater('m-a', aLoves ? { affinity: { [target]: 1 } } : {}),
            eater('m-b', bLoves ? { affinity: { [target]: 1 } } : {}),
          ],
        }),
      );
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const before = solo(run(seed, false));
      expect(before.map((m) => m.kind).sort()).toEqual(['individual', 'individual', 'lunchbox']);
      // B's love leaves A's own cells (dish and why) byte-identical.
      expect(JSON.stringify(solo(run(seed, true)))).toBe(JSON.stringify(before));
      // A's own love still reads as a favourite on A's own cells.
      const mine = solo(run(seed, true, true)).filter((m) => m.recipeId === target);
      expect(mine.length).toBeGreaterThan(0);
      for (const m of mine) if (m.leftoverOf === null) expect(m.why).toContain('favourite');
    }
  });

  it('a shared cell ranks by the household mean: one member’s love (0.5) is a favourite, a like (0.25) is not (028e)', () => {
    const recipes = pool(6);
    const target = recipes[2]?.id ?? '';
    const run = (seed: number, bRating: number) =>
      draft(
        input({
          seed,
          recipes,
          days: mondayOnly(['m-a', 'm-b'], ['lunch']),
          affinity: { [target]: bRating / 2 },
          eaters: [eater('m-a'), eater('m-b', { affinity: { [target]: bRating } })],
        }),
      );
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const [loved] = filled(run(seed, 1));
      expect(loved?.kind).toBe('shared');
      expect(loved?.recipeId).toBe(target);
      expect(loved?.why).toContain('favourite');
      const [liked] = filled(run(seed, 0.5));
      expect(liked?.kind).toBe('shared');
      expect(liked?.why).not.toContain('favourite');
    }
  });

  it('a love never outranks a clear plan-fit difference (028e)', () => {
    // The loved dish has the right total but no protein portion: a clearly worse fit for PLAN.
    const loved = recipe('r-loved', {
      ingredients: [
        { key: 'a', foodId: 'f-rice', grams: 400 },
        { key: 'c', foodId: 'f-oil', grams: 20 },
      ],
    });
    const twin = recipe('r-twin');
    const run = (seed: number, recipes: PlannerRecipe[]) =>
      draft(
        input({
          seed,
          recipes: [recipe('r-fit'), ...recipes],
          days: mondayOnly(['m-a'], ['lunch']),
          eaters: [eater('m-a', { rules: PLAN, affinity: { 'r-loved': 1, 'r-twin': 1 } })],
        }),
      );
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const [cell] = filled(run(seed, [loved]));
      expect(cell?.recipeId).toBe('r-fit');
      expect(run(seed, [loved]).personal['m-a']?.servings[0]?.fit).toBe('within');
      // Not vacuous: with the same fit, the same love wins.
      expect(filled(run(seed, [twin]))[0]?.recipeId).toBe('r-twin');
    }
    // The loved dish is still eligible: alone, it is picked (with its gaps shown privately).
    const alone = draft(
      input({
        recipes: [loved],
        days: mondayOnly(['m-a'], ['lunch']),
        eaters: [eater('m-a', { rules: PLAN, affinity: { 'r-loved': 1 } })],
      }),
    );
    expect(filled(alone)[0]?.recipeId).toBe('r-loved');
    expect(alone.personal['m-a']?.servings[0]?.fit).toBe('gaps');
  });

  describe.each([
    ['m-a', 'm-b'],
    ['m-b', 'm-a'],
  ] as const)(
    'variety is judged per eater-set: %s’s private data never moves %s’s own cells (028e, ADR-110)',
    (rater, other) => {
      // The rater eats every lunch and dinner alone; the other takes a lunch box every lunch and is
      // out at dinner. No shared cell, so nothing reaches the other's cells but variety itself.
      const week = days(['m-a', 'm-b'], () => ({
        lunch: { diners: [rater], lunchboxes: [other] },
        dinner: { diners: [rater], out: [other] },
      }));
      const recipes = pool(10, (i) =>
        PROTEINS[i % PROTEINS.length] === 'fish' ? { contains: ['fish'] } : {},
      );
      const run = (
        seed: number,
        raterOver: Partial<Eater>,
        affinity: PlannerInput['affinity'] = {},
      ) =>
        draft(
          input({
            seed,
            recipes,
            days: week,
            affinity,
            eaters: [eater(rater, raterOver), eater(other)].sort((x, y) =>
              x.memberId < y.memberId ? -1 : 1,
            ),
          }),
        );
      const otherOf = (d: WeekPlanDraft) =>
        JSON.stringify({
          meals: d.meals.filter((m) => m.eaters.includes(other)),
          personal: d.personal[other],
        });
      const raterOf = (d: WeekPlanDraft) =>
        JSON.stringify(d.meals.filter((m) => m.eaters.includes(rater)));

      it('ratings: a like or love leaves the other’s cells and personal output byte-identical', () => {
        let moved = 0;
        for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
          const before = run(seed, {});
          expect(before.meals.some((m) => m.kind === 'lunchbox' && m.recipeId !== null)).toBe(true);
          expect(before.meals.some((m) => m.kind === 'shared')).toBe(false);
          for (const r of recipes.slice(0, 7))
            for (const rating of [0.5, 1]) {
              const after = run(seed, { affinity: { [r.id]: rating } }, { [r.id]: rating / 2 });
              expect(otherOf(after)).toBe(otherOf(before));
              if (raterOf(after) !== raterOf(before)) moved += 1;
            }
        }
        // Not vacuous: the ratings do move the rater's own cells.
        expect(moved).toBeGreaterThan(10);
      });

      it('hard prefs: an allergy leaves the other’s cells and personal output byte-identical', () => {
        let moved = 0;
        for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
          const before = run(seed, {});
          const after = run(seed, { sensitivities: [{ id: 'fish', level: 'allergy' }] });
          expect(otherOf(after)).toBe(otherOf(before));
          const fish = new Set(recipes.filter((r) => r.contains.includes('fish')).map((r) => r.id));
          for (const m of after.meals)
            if (m.eaters.includes(rater)) expect(fish.has(m.recipeId ?? '')).toBe(false);
          if (raterOf(after) !== raterOf(before)) moved += 1;
        }
        expect(moved).toBeGreaterThan(4);
      });
    },
  );

  describe.each([
    ['m-a', 'm-b'],
    ['m-b', 'm-a'],
  ] as const)(
    'known share, maxNew and relaxed per eater-set: %s’s private picks never move what %s sees (028e2, ADR-110)',
    (owner, viewer) => {
      // Shared lunches; the owner dines alone (the viewer is out). Lunch and dinner dishes are
      // disjoint and free of animal protein, so variety links nothing across the two: only the
      // week-level counts (known share, maxNew, relaxed) could carry the owner's picks over.
      const week = days(['m-a', 'm-b'], () => ({
        lunch: { diners: ['m-a', 'm-b'] },
        dinner: { diners: [owner], out: [viewer] },
      }));
      const lunches = [
        ...pool(3, () => ({ meals: ['lunch'], protein: 'none' })).map(renamed('l')),
        ...pool(4, () => ({ meals: ['lunch'], protein: 'none', known: false })).map(renamed('n')),
      ];
      const dinners = pool(8, () => ({
        meals: ['dinner'],
        protein: 'none',
        contains: ['milk'],
      })).map(renamed('d'));
      const newDinner = recipe('r-nd', { meals: ['dinner'], protein: 'none', known: false });
      const run = (seed: number, ownerOver: Partial<Eater>, o: Partial<PlannerInput> = {}) =>
        draft(
          input({
            seed,
            days: week,
            recipes: [...lunches, ...dinners, newDinner],
            novelty: { maxNew: 2, strict: true },
            eaters: [eater(owner, ownerOver), eater(viewer)].sort((x, y) =>
              x.memberId < y.memberId ? -1 : 1,
            ),
            ...o,
          }),
        );
      const seen = (d: WeekPlanDraft) =>
        JSON.stringify({
          meals: d.meals.filter((m) => m.eaters.includes(viewer)),
          personal: d.personal[viewer],
        });
      const ownerDinners = (d: WeekPlanDraft) =>
        d.meals.filter((m) => m.meal === 'dinner').map((m) => m.recipeId);

      it('known share: the owner’s unfilled dinners (an allergy) leave the shared lunches byte-identical', () => {
        for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
          const before = run(seed, {});
          const after = run(seed, { sensitivities: [{ id: 'milk', level: 'allergy' }] });
          // Not vacuous: the allergy empties every dinner the owner eats alone.
          expect(ownerDinners(before).every((id) => id !== null)).toBe(true);
          expect(ownerDinners(after).every((id) => id === null)).toBe(true);
          expect(seen(after)).toBe(seen(before));
        }
      });

      it('maxNew: a new dish fixed on the owner’s own dinner leaves the shared lunches byte-identical', () => {
        const D0 = `2027-01-04:dinner:individual:${owner}`;
        let news = 0;
        const one = { novelty: { maxNew: 1, strict: true } };
        for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
          const known = run(seed, {}, { ...one, fixed: [{ key: D0, recipeId: 'r-d000' }] });
          const fresh = run(seed, {}, { ...one, fixed: [{ key: D0, recipeId: 'r-nd' }] });
          expect(seen(fresh)).toBe(seen(known));
          news += known.meals.filter(
            (m) => m.meal === 'lunch' && m.recipeId?.startsWith('r-n') === true,
          ).length;
        }
        // Not vacuous: the shared lunches do take new dishes, so a household count would bind.
        expect(news).toBeGreaterThan(0);
      });

      it('relaxed: each member’s codes judge only the cells they eat', () => {
        // Two dinner dishes for seven dinners: the owner's own week relaxes variety, the viewer's
        // (shared lunches with seven lunch dishes) does not, and the owner's allergy never shows.
        const few = (seed: number, ownerOver: Partial<Eater>) =>
          run(seed, ownerOver, { recipes: [...lunches, ...dinners.slice(0, 2)] });
        for (const seed of [1, 2, 3, 4]) {
          const d = few(seed, {});
          expect(d.personal[owner]?.relaxed).toContain('variety');
          expect(d.personal[viewer]?.relaxed).toEqual([]);
          expect(d.relaxed).toContain('variety');
          const allergic = few(seed, { sensitivities: [{ id: 'milk', level: 'allergy' }] });
          expect(seen(allergic)).toBe(seen(d));
        }
      });
    },
  );

  describe.each([
    ['m-a', 'm-b'],
    ['m-b', 'm-a'],
  ] as const)(
    'shared-cell why: %s’s own cells never reach the reasons %s reads on a shared cell (028e2 review)',
    (owner, viewer) => {
      // The owner lunches alone (the viewer is out); dinners are shared. Lunch dishes are poultry
      // with milk or fish, dinner dishes fish: the owner's milk allergy leaves fish lunches only,
      // the same protein as that day's shared dinner.
      const week = days(['m-a', 'm-b'], () => ({
        lunch: { diners: [owner], out: [viewer] },
        dinner: { diners: ['m-a', 'm-b'] },
      }));
      const recipes = [
        ...pool(7, () => ({ meals: ['lunch'], protein: 'poultry', contains: ['milk'] })).map(
          renamed('lp'),
        ),
        ...pool(7, () => ({ meals: ['lunch'], protein: 'fish' })).map(renamed('lf')),
        ...pool(7, () => ({ meals: ['dinner'], protein: 'fish' })).map(renamed('df')),
      ];
      const run = (seed: number, ownerOver: Partial<Eater>) =>
        draft(
          input({
            seed,
            days: week,
            recipes,
            eaters: [eater(owner, ownerOver), eater(viewer)].sort((x, y) =>
              x.memberId < y.memberId ? -1 : 1,
            ),
          }),
        );
      const seen = (d: WeekPlanDraft) =>
        JSON.stringify({
          meals: d.meals.filter((m) => m.eaters.includes(viewer)),
          personal: d.personal[viewer],
        });

      it('an allergy on the owner’s own lunches leaves the shared dinners’ why byte-identical', () => {
        for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
          const before = run(seed, {});
          const after = run(seed, { sensitivities: [{ id: 'milk', level: 'allergy' }] });
          // Not vacuous: the allergy puts fish on every owner lunch, conflicting with the dinner.
          const lunches = after.meals.filter((m) => m.meal === 'lunch');
          expect(lunches.every((m) => m.recipeId?.startsWith('r-lf') === true)).toBe(true);
          expect(lunches.some((m) => m.why.includes('relaxedVariety'))).toBe(true);
          expect(after.meals.some((m) => m.kind === 'shared' && m.recipeId !== null)).toBe(true);
          expect(seen(after)).toBe(seen(before));
        }
      });
    },
  );

  describe.each([
    ['m-a', 'm-b'],
    ['m-b', 'm-a'],
  ] as const)(
    'shared tier first: %s’s own cells never move a shared pick, nor through it %s’s own cells (028e2)',
    (owner, other) => {
      // Monday: the owner lunches alone, dinner is shared. Tuesday: the other dines alone. A lunch
      // dish's protein could block the shared dinner's fish (one protein a day), and the shared
      // dinner's dish is barred from the other's Tuesday dinner (the repeat gap).
      const week = days(['m-a', 'm-b'], (i) => ({
        lunch: i === 0 ? { diners: [owner], out: [other] } : { diners: [] },
        dinner:
          i === 0
            ? { diners: ['m-a', 'm-b'] }
            : i === 1
              ? { diners: [other], out: [owner] }
              : { diners: [] },
      }));
      const recipes = [
        recipe('r-lfish', { meals: ['lunch'], protein: 'fish' }),
        recipe('r-lpoultry', { meals: ['lunch'], protein: 'poultry', contains: ['milk'] }),
        recipe('r-dfish', { meals: ['dinner'], protein: 'fish' }),
        recipe('r-dpoultry', { meals: ['dinner'], protein: 'poultry' }),
        recipe('r-deggs', { meals: ['dinner'], protein: 'eggs' }),
      ];
      const love = { 'r-dfish': 1 };
      const run = (seed: number, ownerOver: Partial<Eater>) =>
        draft(
          input({
            seed,
            days: week,
            recipes,
            affinity: love,
            eaters: [
              eater(owner, { acceptsLeftovers: false, ...ownerOver }),
              eater(other, { acceptsLeftovers: false, affinity: love }),
            ].sort((x, y) => (x.memberId < y.memberId ? -1 : 1)),
          }),
        );
      const seen = (d: WeekPlanDraft) =>
        JSON.stringify({
          meals: d.meals.filter((m) => m.eaters.includes(other)),
          personal: d.personal[other],
        });
      const lunch = (d: WeekPlanDraft) => d.meals.find((m) => m.meal === 'lunch');
      const base = { affinity: { ...love, 'r-lpoultry': 1 } };

      // Placed by fewest options first alone, the owner's lunch (one or two options) went before
      // the shared dinner (three): a fish lunch then moved the shared dinner off fish, and with it
      // the other's Tuesday dinner. The allergy leaves fish as the only lunch; the love is held off
      // fish by the shared dinner placed first.
      it.each([
        [
          'a milk allergy',
          { ...base, sensitivities: [{ id: 'milk' as const, level: 'allergy' as const }] },
          'r-lfish',
        ],
        [
          'a love moved to another lunch dish',
          { affinity: { ...love, 'r-lfish': 1 } },
          'r-lpoultry',
        ],
      ])(
        '%s on the owner’s lunch-only dish leaves the other’s cells byte-identical',
        (_, over, owned) => {
          for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
            const before = run(seed, base);
            const after = run(seed, over);
            expect(lunch(before)?.recipeId).toBe('r-lpoultry');
            expect(lunch(after)?.recipeId).toBe(owned);
            expect(after.meals.find((m) => m.kind === 'shared')?.recipeId).toBe('r-dfish');
            expect(seen(after)).toBe(seen(before));
          }
        },
      );
    },
  );

  describe.each([
    ['m-a', 'm-b'],
    ['m-b', 'm-a'],
  ] as const)(
    'scoped flags: %s’s own cells never flag a shared meal %s reads (028e2, relaxFlags `scoped`)',
    (owner, viewer) => {
      const order = (x: Eater, y: Eater) => (x.memberId < y.memberId ? -1 : 1);
      const seen = (d: WeekPlanDraft) =>
        JSON.stringify({
          meals: d.meals.filter((m) => m.eaters.includes(viewer)),
          personal: d.personal[viewer],
        });

      it('fresh cooks: the owner’s own cooks of the shared dish never flag Friday’s shared dinner', () => {
        // Shared dinners on Monday and Friday can only hold r-only; the owner lunches alone on
        // Tuesday and Wednesday, where a milk allergy leaves r-only too (four fresh cooks for the
        // owner, two on the shared cells).
        const week = days(['m-a', 'm-b'], (i) => ({
          lunch: i === 1 || i === 2 ? { diners: [owner], out: [viewer] } : { diners: [] },
          dinner: i === 0 || i === 4 ? { diners: ['m-a', 'm-b'] } : { diners: [] },
        }));
        const recipes = [
          recipe('r-only', { protein: 'none' }),
          recipe('r-l1', { meals: ['lunch'], protein: 'none', contains: ['milk'] }),
          recipe('r-l2', { meals: ['lunch'], protein: 'none', contains: ['milk'] }),
        ];
        const run = (seed: number, ownerOver: Partial<Eater>) =>
          draft(
            input({
              seed,
              days: week,
              recipes,
              eaters: [
                eater(owner, { acceptsLeftovers: false, ...ownerOver }),
                eater(viewer, { acceptsLeftovers: false }),
              ].sort(order),
            }),
          );
        for (const seed of [1, 2, 3, 4]) {
          const before = run(seed, {});
          const after = run(seed, { sensitivities: [{ id: 'milk', level: 'allergy' }] });
          // Not vacuous: every cell holds r-only, so the owner eats four fresh cooks of it.
          expect(filled(after).every((m) => m.recipeId === 'r-only')).toBe(true);
          expect(filled(after)).toHaveLength(4);
          const friday = after.meals.find((m) => m.kind === 'shared' && m.date === '2027-01-08');
          expect(friday?.recipeId).toBe('r-only');
          expect(friday?.why).not.toContain('relaxedVariety');
          expect(seen(after)).toBe(seen(before));
        }
      });

      it('fixed own meal: a fish or poultry lunch fixed on the owner’s own Monday leaves the shared fish dinner’s why identical', () => {
        const week = days(['m-a', 'm-b'], (i) => ({
          lunch: i === 0 ? { diners: [owner], out: [viewer] } : { diners: [] },
          dinner: i === 0 ? { diners: ['m-a', 'm-b'] } : { diners: [] },
        }));
        const recipes = [
          recipe('r-lfish', { meals: ['lunch'], protein: 'fish' }),
          recipe('r-lpoultry', { meals: ['lunch'], protein: 'poultry' }),
          recipe('r-dfish', { meals: ['dinner'], protein: 'fish' }),
        ];
        const key = `2027-01-04:lunch:individual:${owner}`;
        const run = (seed: number, recipeId: string) =>
          draft(
            input({
              seed,
              days: week,
              recipes,
              fixed: [{ key, recipeId }],
              eaters: [eater(owner), eater(viewer)].sort(order),
            }),
          );
        for (const seed of [1, 2, 3, 4]) {
          const poultry = run(seed, 'r-lpoultry');
          const fish = run(seed, 'r-lfish');
          const dinner = (d: WeekPlanDraft) => d.meals.find((m) => m.kind === 'shared');
          // Not vacuous: the fish lunch shares the shared dinner's protein on the same day.
          expect(dinner(fish)?.recipeId).toBe('r-dfish');
          expect(dinner(fish)?.why).toEqual(dinner(poultry)?.why);
          expect(dinner(fish)?.why).not.toContain('relaxedVariety');
          expect(seen(fish)).toBe(seen(poultry));
        }
      });
    },
  );

  it('ranks a smallOk dish down but still uses it, and keeps the weekly cap hard', () => {
    const plain = recipe('r-plain', { protein: 'fish' });
    const milky = recipe('r-milk', { protein: 'poultry', contains: ['milk'] });
    const lactose = eater('m-b', { sensitivities: [{ id: 'lactose', level: 'smallOk' }] });
    const one = (seed: number) =>
      draft(
        input({
          seed,
          days: mondayOnly(['m-a', 'm-b'], ['lunch']),
          recipes: [milky, plain],
          eaters: [eater('m-a'), lactose],
        }),
      );
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8])
      expect(one(seed).meals[0]?.recipeId).toBe('r-plain');
    const both = draft(
      input({
        days: mondayOnly(['m-a', 'm-b'], ['lunch', 'dinner']),
        recipes: [milky, plain],
        eaters: [eater('m-a'), lactose],
      }),
    );
    expect(
      filled(both)
        .map((m) => m.recipeId)
        .sort(),
    ).toEqual(['r-milk', 'r-plain']);
    const capped = draft(
      input({
        days: mondayOnly(['m-a', 'm-b'], ['lunch', 'dinner']),
        recipes: [milky, plain],
        eaters: [eater('m-a'), { ...lactose, smallOkWeeklyCap: 0 }],
      }),
    );
    // Variety relaxes (the same dish twice) before the cap ever would.
    expect(filled(capped).map((m) => m.recipeId)).toEqual(['r-plain', 'r-plain']);
    expect(capped.relaxed).toEqual(['variety']);
    const only = draft(
      input({
        recipes: [milky],
        eaters: [eater('m-a'), { ...lactose, smallOkWeeklyCap: 1 }],
      }),
    );
    expect(only.stats.filled).toBe(1);
    expect(only.meals.filter((m) => m.unfilled === 'noEligibleRecipe')).toHaveLength(13);
  });

  it('marks home cells with no cooking time as noCookTime and leaves them empty', () => {
    const d = draft(
      input({
        eaters: DECLINE,
        recipes: pool(20),
        days: days(['m-a', 'm-b'], (i) => (i === 2 ? { dinner: { minutes: 0 } } : {})),
      }),
    );
    const m = d.meals.find((x) => x.key === '2027-01-06:dinner:shared:all');
    expect(m?.recipeId).toBeNull();
    expect(m?.unfilled).toBe('noCookTime');
    expect(m?.why).toEqual([]);
    expect(d.stats.filled).toBe(13);
  });

  it('relaxes only the known ratio when the repertoire has no known dishes', () => {
    // 7 new dishes may each be cooked twice, enough to cover the week within the variety rules. The
    // greedy pass does not always find such a cover (on a few seeds it spends variety), so the seed
    // is pinned to one where it does.
    const d = draft(
      input({ seed: 3, recipes: pool(20, () => ({ known: false })), novelty: { maxNew: 7 } }),
    );
    expect(d.relaxed).toEqual(['knownRatio']);
    expect(d.stats.filled).toBe(14);
    expect(d.stats.known).toBe(0);
    expect(d.stats.newDistinct).toBeLessThanOrEqual(7);
    expect(d.meals.some((m) => m.why.includes('relaxedVariety'))).toBe(false);
    expect(d.meals.some((m) => m.why.includes('relaxedNovelty'))).toBe(false);
  });

  it('keeps the new-dish cap when the known ratio relaxes, spending variety first', () => {
    // 14 cells cannot be filled by 2 new dishes without repeats, so variety (the
    // lower rung) relaxes; novelty is never spent just because knownRatio was.
    const d = draft(input({ recipes: pool(20, () => ({ known: false })) }));
    expect(d.relaxed).toEqual(['variety', 'knownRatio']);
    expect(d.stats.filled).toBe(14);
    expect(d.stats.newDistinct).toBeLessThanOrEqual(2);
    expect(d.meals.some((m) => m.why.includes('relaxedNovelty'))).toBe(false);
  });

  it('relaxes variety before leaving a cell empty, and novelty before the known ratio', () => {
    const d = draft(input({ recipes: pool(2) }));
    expect(d.stats.filled).toBe(14);
    expect(d.relaxed).toEqual(['variety']);
    expect(d.meals.some((m) => m.why.includes('relaxedVariety'))).toBe(true);
    const n = draft(
      input({
        days: mondayOnly(['m-a', 'm-b'], ['lunch']),
        recipes: pool(5, () => ({ known: false })),
        novelty: { maxNew: 0 },
      }),
    );
    expect(n.relaxed).toEqual(['novelty', 'knownRatio']);
    expect(n.meals.some((m) => m.why.includes('relaxedNovelty'))).toBe(true);
    // Relaxation never lists codes outside the ladder, in ladder order.
    expect([...n.relaxed].sort((a, b) => RELAX_CODES.indexOf(a) - RELAX_CODES.indexOf(b))).toEqual(
      n.relaxed,
    );
  });

  it('never relaxes a tag max rule', () => {
    const rules: PlanRulesContent = { ...PLAN, slots: [] };
    const d = draft(
      input({
        recipes: pool(10, () => ({ tags: ['packable', 'fried'] })),
        eaters: [eater('m-a', { rules }), eater('m-b')],
      }),
    );
    expect(filled(d)).toHaveLength(1);
    expect(d.meals.filter((m) => m.unfilled === 'noEligibleRecipe')).toHaveLength(13);
  });

  it('ranks recently eaten dishes down and says when a pick was not recent', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const d = draft(
        input({
          seed,
          days: mondayOnly(['m-a', 'm-b'], ['lunch']),
          recipes: pool(2, () => ({ protein: 'none' })),
          recent: [{ recipeId: 'r-000', date: '2027-01-03' }],
        }),
      );
      expect(d.meals[0]?.recipeId).toBe('r-001');
      expect(d.meals[0]?.why).toContain('notRecent');
    }
  });

  it('pushes dishes a tag min rule needs, without saying why in shared output', () => {
    const rules: PlanRulesContent = {
      ...PLAN,
      slots: [],
      rules: [
        {
          kind: 'count',
          id: 'peixe-semana',
          subject: { type: 'tag', id: 'fishy' },
          per: 'week',
          min: 2,
          text: 'Peixe 2 vezes por semana',
        },
      ],
    };
    const d = draft(
      input({
        recipes: [...pool(20), recipe('r-fishy', { protein: 'none', tags: ['packable', 'fishy'] })],
        eaters: [eater('m-a', { rules }), eater('m-b')],
      }),
    );
    expect(filled(d).filter((m) => m.recipeId === 'r-fishy')).toHaveLength(2);
    expect(d.personal['m-a']?.ruleShort).toEqual([]);
    const progress = d.personal['m-a']?.servings.filter((s) => s.why.includes('ruleProgress'));
    expect(progress).toHaveLength(2);
  });

  it('gives each seed its own week from a rich pool, and the same seed the same week', () => {
    const inp = (seed: number) => input({ seed, recipes: pool(40) });
    const a = draft(inp(1));
    const b = draft(inp(2));
    expect(a.meals.map((m) => m.recipeId)).not.toEqual(b.meals.map((m) => m.recipeId));
    expect(draft(inp(1))).toEqual(a);
    expect(a.seed).toBe(1);
  });

  it('keeps fixed meals verbatim, accepts leftovers of fixed meals, and refuses violating ones', () => {
    const L0 = '2027-01-04:lunch:shared:all';
    const D0 = '2027-01-04:dinner:shared:all';
    const L1 = '2027-01-05:lunch:shared:all';
    const d = draft(
      input({
        recipes: pool(20),
        fixed: [
          { key: D0, recipeId: 'r-010' },
          { key: L1, recipeId: 'r-010', leftoverOf: D0 },
        ],
      }),
    );
    expect(d.meals.find((m) => m.key === D0)).toMatchObject({ recipeId: 'r-010', why: ['fixed'] });
    expect(d.meals.find((m) => m.key === L1)).toMatchObject({
      recipeId: 'r-010',
      leftoverOf: D0,
      why: ['leftover'],
    });
    expect(d.meals.find((m) => m.key === L0)?.recipeId).not.toBeNull();

    const bad = generateWeek(
      input({
        recipes: [recipe('r-milk', { contains: ['milk'] }), ...pool(3)],
        eaters: [eater('m-a'), eater('m-b', { sensitivities: [{ id: 'milk', level: 'allergy' }] })],
        fixed: [
          { key: L0, recipeId: 'r-000' },
          { key: D0, recipeId: 'r-milk' },
        ],
      }),
    );
    expect(bad).toEqual({
      ok: false,
      error: 'fixedViolates',
      issues: [{ code: 'fixedViolates', path: 'fixed[1]' }],
      personal: { 'm-b': [{ code: 'fixedViolates', path: 'fixed[1]' }] },
    });
    if (!bad.ok && bad.error === 'fixedViolates') {
      expect(fixedRefusalFor(bad, 'm-a')).toEqual([{ code: 'fixedViolates', path: 'fixed[1]' }]);
      expect(fixedRefusalFor(bad, 'm-b')).toEqual([{ code: 'fixedViolates', path: 'fixed[1]' }]);
    }
  });

  it('puts packable recipes in lunch boxes and says so', () => {
    const recipes = [...pool(10), ...pool(10, () => ({ tags: [] })).map(renamed('np'))];
    const d = draft(
      input({
        recipes,
        eaters: DECLINE,
        days: days(['m-a', 'm-b'], () => ({ lunch: { diners: ['m-a'], lunchboxes: ['m-b'] } })),
      }),
    );
    const boxes = d.meals.filter((m) => m.kind === 'lunchbox');
    expect(boxes).toHaveLength(7);
    for (const m of boxes) {
      expect(m.cook).toBeNull();
      expect(m.recipeId?.startsWith('r-0')).toBe(true);
      expect(m.why).toContain('packable');
    }
  });

  it('returns private servings per eater with a plan and unmet min rules as ruleShort', () => {
    const rules: PlanRulesContent = {
      ...PLAN,
      rules: [
        ...PLAN.rules,
        {
          kind: 'count',
          id: 'peixe-semana',
          subject: { type: 'tag', id: 'fishy' },
          per: 'week',
          min: 3,
          text: 'Peixe 3 vezes por semana',
        },
      ],
    };
    const d = draft(
      input({
        recipes: [...pool(10), recipe('r-fishy', { tags: ['packable', 'fishy'] })],
        days: mondayOnly(['m-a', 'm-b'], ['lunch', 'dinner']),
        eaters: [eater('m-a', { rules }), eater('m-b')],
      }),
    );
    expect(Object.keys(d.personal)).toEqual(['m-a', 'm-b']);
    expect(d.personal['m-b']).toMatchObject({ servings: [], ruleShort: [] });
    // No breakfast or snack recipes: m-b's default personal slots (030b) stay unfilled.
    for (const m of d.personal['m-b']?.meals ?? []) expect(m.unfilled).toBe('noEligibleRecipe');
    const mine = d.personal['m-a'];
    expect(mine?.ruleShort).toEqual(['peixe-semana']);
    expect(mine?.servings.map((s) => s.key)).toEqual(filled(d).map((m) => m.key));
    for (const s of mine?.servings ?? []) for (const w of s.why) expect(DIET_WHY).toContain(w);
    // The lunch picks an exact recipe for PLAN's lunch; dinner has no `fishy` pressure left to use.
    const lunch = mine?.servings.find((s) => s.key.includes(':lunch:'));
    expect(lunch?.fit === 'within' || lunch?.fit === 'gaps').toBe(true);
    expect(d.meals.some((m) => m.recipeId === 'r-fishy')).toBe(true);
  });

  it('gives noSlot servings when the day type has no slot for the meal', () => {
    const rules: PlanRulesContent = { ...PLAN, rules: [] };
    const d = draft(
      input({
        recipes: pool(10),
        days: mondayOnly(['m-a', 'm-b'], ['lunch', 'dinner']),
        eaters: [
          eater('m-a', {
            rules,
            dayTypes: ['training', 'rest', 'rest', 'rest', 'rest', 'rest', 'rest'],
          }),
          eater('m-b'),
        ],
      }),
    );
    // PLAN has a training lunch but no training dinner.
    const dinner = d.personal['m-a']?.servings.find((s) => s.key.includes(':dinner:'));
    expect(dinner).toEqual({
      key: '2027-01-04:dinner:shared:all',
      scale: 1,
      gaps: [],
      fit: 'noSlot',
      why: ['noSlot'],
    });
  });
});

function renamed(prefix: string) {
  return (r: PlannerRecipe, i: number): PlannerRecipe => ({
    ...r,
    id: `r-${prefix}${String(i).padStart(3, '0')}`,
  });
}

describe.each([
  ['m-a', 'm-b'],
  ['m-b', 'm-a'],
] as const)(
  'extras are judged per eater-set: %s’s private data never moves %s’s own cells (032f, ADR-094)',
  (rater, other) => {
    const soup = (id: string, servings: number, o: Partial<PlannerRecipe> = {}) =>
      recipe(id, {
        tags: ['soup'],
        protein: 'none',
        servings,
        ingredients: [{ key: 'a', foodId: 'f-veg', grams: 100 * servings }],
        ...o,
      });
    // Everyone likes every main a little, so a soup is never a main unless the rater loves it.
    const likes = Object.fromEntries(pool(10).map((r) => [r.id, 0.5]));
    const run = (
      seed: number,
      week: PlannerInput['days'],
      recipes: PlannerRecipe[],
      o: Partial<Eater>,
    ) =>
      draft(
        input({
          seed,
          recipes,
          days: week,
          affinity: likes,
          extras: { starter: true, dessert: false },
          eaters: [
            eater(rater, { ...o, affinity: { ...likes, ...o.affinity } }),
            eater(other, { affinity: likes }),
          ].sort((x, y) => (x.memberId < y.memberId ? -1 : 1)),
        }),
      );
    const otherOf = (d: WeekPlanDraft) =>
      JSON.stringify({
        meals: d.meals.filter((m) => m.eaters.includes(other)),
        personal: d.personal[other],
      });

    it('no shared meal: the rater’s ratings and hard prefs leave the other’s extras byte-identical', () => {
      // The rater eats every lunch alone, the other every dinner: each has their own batches.
      const week = days(['m-a', 'm-b'], () => ({
        lunch: { diners: [rater], out: [other] },
        dinner: { diners: [other], out: [rater] },
      }));
      const recipes = [...pool(10), soup('s-one', 2, { contains: ['celery'] }), soup('s-two', 2)];
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const before = run(seed, week, recipes, {});
        expect(before.meals.some((m) => m.eaters.includes(other) && m.extras !== undefined)).toBe(
          true,
        );
        for (const o of [
          { affinity: { 's-one': 1 } },
          { affinity: { 's-two': 1 } },
          { sensitivities: [{ id: 'celery', level: 'allergy' }] },
          { acceptsLeftovers: false },
          { rules: PLAN },
        ] satisfies Partial<Eater>[] as Partial<Eater>[])
          expect(otherOf(run(seed, week, recipes, o))).toBe(otherOf(before));
      }
    });

    it('a batch cooked at a shared meal: the rater’s hidden meal holds its serving, eaten or not', () => {
      // Monday lunch shared (the cook), Monday dinner the rater alone, Tuesday lunch the other
      // alone; nobody home otherwise.
      const week = days(['m-a', 'm-b'], (i) => ({
        lunch: { diners: i === 0 ? ['m-a', 'm-b'] : i === 1 ? [other] : [] },
        dinner: { diners: i === 0 ? [rater] : [] },
      }));
      const recipes = [...pool(10), soup('s-pot', 3, { contains: ['soy'] })];
      const before = run(1, week, recipes, {});
      const alone = (id: string) =>
        before.meals.find((m) => m.eaters.length === 1 && m.eaters[0] === id);
      // 3 servings: 2 at the cook, the rater's dinner takes the last, none left for Tuesday.
      expect(alone(rater)?.extras).toEqual([
        { role: 'starter', recipeId: 's-pot', leftoverOf: before.meals[0]?.key },
      ]);
      expect(alone(other)?.extras).toBeUndefined();
      // Each keeps the rater's hidden dinner from the soup (their leftovers preference, or a
      // weekly cap of 1 on a `smallOk` sensitivity, the cook already counts 1); its serving stays
      // held, so Tuesday still gets none.
      for (const o of [
        { acceptsLeftovers: false },
        { sensitivities: [{ id: 'soy', level: 'smallOk' }], smallOkWeeklyCap: 1 },
      ] satisfies Partial<Eater>[] as Partial<Eater>[])
        expect(otherOf(run(1, week, recipes, o))).toBe(otherOf(before));
    });
  },
);

describe('generateWeek leftovers (032a)', () => {
  const D = (i: number, meal: 'lunch' | 'dinner') =>
    `2027-01-${String(4 + i).padStart(2, '0')}:${meal}:shared:all`;
  const byKey = (d: WeekPlanDraft) => new Map(d.meals.map((m) => [m.key, m]));

  it('AC2: Monday’s shared dinner is cooked for Tuesday’s lunch box', () => {
    const box = '2027-01-05:lunch:lunchbox:m-a';
    const inp = input({
      recipes: [...pool(12), ...pool(6, () => ({ tags: [] })).map(renamed('np'))],
      days: days(['m-a', 'm-b'], (i) =>
        i === 1 ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } } : {},
      ),
    });
    const m = byKey(draft(inp));
    const src = m.get(D(0, 'dinner'));
    const lb = m.get(box);
    expect(src?.cooksFor).toEqual([D(0, 'dinner'), box]);
    expect(lb).toMatchObject({ leftoverOf: D(0, 'dinner'), cooksFor: [], why: ['leftover'] });
    expect(lb?.recipeId).toBe(src?.recipeId);
    expect(inp.recipes.find((r) => r.id === lb?.recipeId)?.tags).toContain('packable');
    for (const x of m.values()) if (x !== src && x !== lb) expect(x.cooksFor).toEqual([x.key]);
  });

  it('a busy Thursday is fed from Wednesday instead of staying empty', () => {
    const d = draft(
      input({
        recipes: pool(20),
        days: days(['m-a', 'm-b'], (i) =>
          i === 3 ? { lunch: { minutes: 0 }, dinner: { minutes: 0 } } : {},
        ),
      }),
    );
    const m = byKey(d);
    expect(m.get(D(3, 'lunch'))?.leftoverOf).toBe(D(2, 'dinner'));
    expect(m.get(D(3, 'dinner'))?.leftoverOf).toBe(D(2, 'lunch'));
    expect(d.meals.filter((x) => x.unfilled !== undefined)).toEqual([]);
    expect(d.stats.filled).toBe(14);
  });

  it('a no-time cell with no earlier cook stays noCookTime', () => {
    const d = draft(
      input({
        recipes: pool(20),
        days: days(['m-a', 'm-b'], (i) => (i === 0 ? { lunch: { minutes: 0 } } : {})),
      }),
    );
    expect(byKey(d).get(D(0, 'lunch'))).toMatchObject({ recipeId: null, unfilled: 'noCookTime' });
  });

  it('batch on Wednesday and Sunday with 3 fridge days covers Thursday to Saturday', () => {
    const d = draft(
      input({
        recipes: pool(20),
        household: {
          equipment: [],
          rhythm: { kind: 'batch', batchDays: [2, 6], fridgeDays: 3, useFreezer: false },
        },
      }),
    );
    const m = byKey(d);
    for (const i of [2, 6])
      for (const meal of ['lunch', 'dinner'] as const)
        expect(m.get(D(i, meal))?.leftoverOf).toBeNull();
    // Monday and Tuesday have no batch cook before them: Monday lunch is cooked fresh and, as a
    // source (AC1), covers the rest of Monday and Tuesday.
    expect(m.get(D(0, 'lunch'))?.leftoverOf).toBeNull();
    for (const k of [D(0, 'dinner'), D(1, 'lunch'), D(1, 'dinner')])
      expect(m.get(k)?.leftoverOf).toBe(D(0, 'lunch'));
    for (const i of [3, 4, 5]) {
      expect(m.get(D(i, 'lunch'))?.leftoverOf).toBe(D(2, 'dinner'));
      expect(m.get(D(i, 'dinner'))?.leftoverOf).toBe(D(2, 'lunch'));
    }
    expect(m.get(D(2, 'dinner'))?.cooksFor).toEqual([
      D(2, 'dinner'),
      D(3, 'lunch'),
      D(4, 'lunch'),
      D(5, 'lunch'),
    ]);
  });

  it('the freezer covers past the fridge days only with a freezes dish', () => {
    const household = {
      equipment: [],
      rhythm: { kind: 'batch', batchDays: [0], fridgeDays: 1, useFreezer: true },
    } as const;
    const plain = byKey(draft(input({ recipes: pool(20), household })));
    // Without `freezes`, each Monday cook keeps only its Tuesday leftover.
    expect(plain.get(D(0, 'dinner'))?.cooksFor).toEqual([D(0, 'dinner'), D(1, 'lunch')]);
    expect(plain.get(D(0, 'lunch'))?.cooksFor).toEqual([D(0, 'lunch'), D(1, 'dinner')]);
    const inp = input({
      recipes: pool(20, (i) => (i < 4 ? { tags: ['packable', 'freezes'] } : {})),
      household,
    });
    const frozen = draft(inp);
    const tagged = new Set(['r-000', 'r-001', 'r-002', 'r-003']);
    for (const x of frozen.meals) {
      if (x.leftoverOf === null) continue;
      if (x.date > '2027-01-05') expect(tagged.has(x.recipeId ?? '')).toBe(true);
    }
    expect(frozen.meals.filter((x) => x.leftoverOf !== null)).toHaveLength(12);
  });

  it('a person who declines never gets leftovers; the other one still does', () => {
    const d = draft(
      input({
        recipes: pool(20),
        eaters: [eater('m-a'), eater('m-b', { acceptsLeftovers: false })],
        household: {
          equipment: [],
          rhythm: { kind: 'cookOnceEatTwice', batchDays: [0], fridgeDays: 2, useFreezer: false },
        },
        days: days(['m-a', 'm-b'], (i) =>
          i === 1 ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } } : {},
        ),
      }),
    );
    const left = d.meals.filter((m) => m.leftoverOf !== null);
    expect(left.map((m) => m.key)).toEqual(['2027-01-05:lunch:lunchbox:m-a']);
  });
});
