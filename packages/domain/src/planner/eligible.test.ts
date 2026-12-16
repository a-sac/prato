import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { daysBetween } from '../dates';
import { days, eater, input, PLAN, plannerInputArb, recipe } from '../../test/arbitraries/planner';
import { mealCells } from './cells';
import { eligible, prepareEaters } from './eligible';
import { fitRecipe } from './fit';
import { planBuckets, recipePortions, slotNeeds } from './needs';
import type { MealCell, PlannerInput, PlannerRecipe } from './types';

const cellOf = (inp: PlannerInput, key: string): MealCell => {
  const c = mealCells(inp.days).find((x) => x.key === key);
  if (!c) throw new Error(`no cell ${key}`);
  return c;
};
const check = (inp: PlannerInput, r: PlannerRecipe, key: string) =>
  eligible(r, cellOf(inp, key), prepareEaters(inp), inp.household);

describe('eligible (AC6)', () => {
  const LUNCH = '2027-01-04:lunch:shared:all';

  it('accepts a dish that suits everyone and returns private fits', () => {
    const inp = input();
    const e = check(inp, recipe('r-001'), LUNCH);
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    expect(e.fits['m-a']).toMatchObject({ ok: true, scale: 1, gaps: [] });
    expect(e.fits['m-b']).toBeNull();
  });

  it('an allergy excludes the fish dish at a shared dinner, not the other member’s own lunch', () => {
    const inp = input({
      days: days(['m-a', 'm-b'], () => ({
        lunch: { diners: ['m-a'], out: ['m-b'] },
      })),
      eaters: [
        eater('m-a', { rules: PLAN }),
        eater('m-b', { sensitivities: [{ id: 'fish', level: 'allergy' }] }),
      ],
    });
    const fish = recipe('r-001', { contains: ['fish'] });
    expect(check(inp, fish, '2027-01-04:dinner:shared:all')).toEqual({
      ok: false,
      reason: 'notForEveryone',
    });
    expect(check(inp, fish, '2027-01-04:lunch:individual:m-a').ok).toBe(true);
  });

  it('strict excludes; smallOk and avoidTags never exclude', () => {
    const dish = recipe('r-001', { contains: ['lactose'], tags: ['packable', 'soup'] });
    const level = (l: 'strict' | 'smallOk') =>
      input({
        eaters: [
          eater('m-a'),
          eater('m-b', { sensitivities: [{ id: 'lactose', level: l }], avoidTags: ['soup'] }),
        ],
      });
    expect(check(level('strict'), dish, LUNCH)).toEqual({ ok: false, reason: 'notForEveryone' });
    expect(check(level('smallOk'), dish, LUNCH).ok).toBe(true);
  });

  it('excludes blocked dishes', () => {
    const inp = input({ eaters: [eater('m-a'), eater('m-b', { blocked: ['r-001'] })] });
    expect(check(inp, recipe('r-001'), LUNCH)).toEqual({ ok: false, reason: 'notForEveryone' });
  });

  it('checks meal, equipment, time, packability and plan maximums', () => {
    const inp = input({
      days: days(['m-a', 'm-b'], (i) =>
        i === 0
          ? {
              lunch: { diners: [], lunchboxes: ['m-a'], minutes: 0, cook: null },
              dinner: { minutes: 0 },
            }
          : {},
      ),
    });
    const box = '2027-01-04:lunch:lunchbox:m-a';
    expect(check(inp, recipe('r-001', { meals: ['dinner'] }), LUNCH.replace('04', '05'))).toEqual({
      ok: false,
      reason: 'meal',
    });
    expect(
      check(inp, recipe('r-001', { equipment: ['bimby'] }), LUNCH.replace('04', '05')),
    ).toEqual({
      ok: false,
      reason: 'equipment',
    });
    expect(check(inp, recipe('r-001', { totalMinutes: 61 }), LUNCH.replace('04', '05'))).toEqual({
      ok: false,
      reason: 'tooLong',
    });
    expect(check(inp, recipe('r-001', { totalMinutes: 21 }), box)).toEqual({
      ok: false,
      reason: 'tooLong',
    });
    expect(check(inp, recipe('r-001', { tags: [] }), box)).toEqual({
      ok: false,
      reason: 'notPackable',
    });
    expect(check(inp, recipe('r-001', { totalMinutes: 20 }), box).ok).toBe(true);
    // Both diners have 0 minutes: never filled, even by a no-cook dish.
    expect(
      check(inp, recipe('r-001', { totalMinutes: 0 }), '2027-01-04:dinner:shared:all'),
    ).toEqual({
      ok: false,
      reason: 'noCookTime',
    });
    const huge = recipe('r-001', { ingredients: [{ key: 'a', foodId: 'f-rice', grams: 2000 }] });
    expect(check(inp, huge, LUNCH.replace('04', '05'))).toEqual({ ok: false, reason: 'excess' });
  });

  it('reheat (032a) skips time and equipment, never packability, safety or plan maximums', () => {
    const inp = input({
      days: days(['m-a', 'm-b'], (i) =>
        i === 0
          ? { lunch: { diners: [], lunchboxes: ['m-a'], cook: null }, dinner: { minutes: 0 } }
          : {},
      ),
    });
    const box = '2027-01-04:lunch:lunchbox:m-a';
    const dinner = '2027-01-04:dinner:shared:all';
    const reheat = (r: PlannerRecipe, key: string) =>
      eligible(r, cellOf(inp, key), prepareEaters(inp), inp.household, { reheat: true });
    const slow = recipe('r-001', { totalMinutes: 90, equipment: ['bimby'] });
    expect(reheat(slow, box).ok).toBe(true);
    const slowDinner = recipe('r-002', {
      totalMinutes: 90,
      equipment: ['bimby'],
      servings: 1,
      ingredients: [
        { key: 'a', foodId: 'f-fish', grams: 120 },
        { key: 'b', foodId: 'f-veg', grams: 150 },
      ],
    });
    expect(check(inp, slowDinner, dinner)).toEqual({ ok: false, reason: 'noCookTime' });
    expect(reheat(slowDinner, dinner).ok).toBe(true);
    expect(reheat(recipe('r-001', { tags: [] }), box)).toEqual({
      ok: false,
      reason: 'notPackable',
    });
    expect(reheat(recipe('r-001', { meals: ['lunch'] }), dinner)).toEqual({
      ok: false,
      reason: 'meal',
    });
    const huge = recipe('r-001', { ingredients: [{ key: 'a', foodId: 'f-rice', grams: 2000 }] });
    expect(reheat(huge, box)).toEqual({ ok: false, reason: 'excess' });
    // An allergen is refused on a reheated meal exactly as on a cooked one.
    const allergic = prepareEaters({
      ...inp,
      eaters: [
        eater('m-a', { rules: PLAN }),
        eater('m-b', { sensitivities: [{ id: 'milk', level: 'allergy' }] }),
      ],
    });
    const milky = { ...slowDinner, contains: ['milk' as const] };
    expect(eligible(milky, cellOf(inp, dinner), allergic, inp.household, { reheat: true })).toEqual(
      { ok: false, reason: 'notForEveryone' },
    );
    expect(
      eligible(slowDinner, cellOf(inp, dinner), allergic, inp.household, { reheat: true }).ok,
    ).toBe(true);
  });

  it('fails closed for an eater it does not know', () => {
    const inp = input();
    const cell = { ...cellOf(inp, LUNCH), eaters: ['m-a', 'm-x'] };
    expect(eligible(recipe('r-001'), cell, prepareEaters(inp), inp.household)).toEqual({
      ok: false,
      reason: 'notForEveryone',
    });
  });

  it('always-excluded foods are hard, per eater (ADR-035)', () => {
    const inp = input({
      days: days(['m-a', 'm-b'], () => ({ lunch: { diners: ['m-a'], out: ['m-b'] } })),
      eaters: [eater('m-a'), eater('m-b', { excludedFoodIds: ['f-cheese'] })],
    });
    const cheesy = recipe('r-001', {
      ingredients: [
        { key: 'a', foodId: 'f-rice', grams: 400 },
        { key: 'b', foodId: 'f-cheese', grams: 40 },
      ],
    });
    expect(check(inp, cheesy, '2027-01-04:dinner:shared:all')).toEqual({
      ok: false,
      reason: 'notForEveryone',
    });
    // m-b does not eat this lunch: their excluded food does not restrict m-a's own meal.
    expect(check(inp, cheesy, '2027-01-04:lunch:individual:m-a').ok).toBe(true);
    expect(check(inp, recipe('r-002'), '2027-01-04:dinner:shared:all').ok).toBe(true);
  });

  it('a lactose sensitivity matches milk dishes; a milk allergy does not match lactose-only', () => {
    const withSens = (id: 'lactose' | 'milk') =>
      input({ eaters: [eater('m-a'), eater('m-b', { sensitivities: [{ id, level: 'strict' }] })] });
    const milk = recipe('r-001', { contains: ['milk'] });
    const lactoseOnly = recipe('r-002', { contains: ['lactose'] });
    expect(check(withSens('lactose'), milk, LUNCH)).toEqual({
      ok: false,
      reason: 'notForEveryone',
    });
    expect(check(withSens('lactose'), lactoseOnly, LUNCH).ok).toBe(false);
    expect(check(withSens('milk'), lactoseOnly, LUNCH).ok).toBe(true);
    expect(check(withSens('milk'), milk, LUNCH).ok).toBe(false);
  });

  it('memoises per-recipe work on the prepared eater', () => {
    const inp = input();
    const prepared = prepareEaters(inp);
    const r = recipe('r-001');
    const a = check(inp, r, LUNCH);
    const cell = cellOf(inp, LUNCH);
    const b = eligible(r, cell, prepared, inp.household);
    const c = eligible(r, cell, prepared, inp.household);
    expect(b).toEqual(a);
    expect(c).toEqual(b);
    expect(prepared[0]?.memo.get(r)?.portions).toBeDefined();
    expect(prepared[0]?.memo.get(r)?.hit).toBeNull();
  });

  it('E1/E2: eligible iff every hard constraint holds', () => {
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const prepared = prepareEaters(inp);
        for (const cell of mealCells(inp.days)) {
          for (const r of inp.recipes) {
            const people = inp.eaters.filter((e) => cell.eaters.includes(e.memberId));
            const oracle =
              (cell.kind === 'lunchbox' || cell.minutes > 0) &&
              r.meals.includes(cell.meal) &&
              r.equipment.every((x) => inp.household.equipment.includes(x)) &&
              r.totalMinutes <= cell.minutes &&
              (!cell.packable || r.tags.includes('packable')) &&
              people.every(
                (e) =>
                  !e.blocked.includes(r.id) &&
                  !e.excludedFoodIds.some((f) => r.ingredients.some((i) => i.foodId === f)) &&
                  !e.sensitivities.some(
                    (s) =>
                      s.level !== 'smallOk' &&
                      (r.contains.includes(s.id) ||
                        (s.id === 'lactose' && r.contains.includes('milk'))),
                  ),
              ) &&
              people.every((e) => {
                if (!e.rules) return true;
                const bs = planBuckets(e.rules, inp.categoryOfFood);
                const dt = e.dayTypes[daysBetween(inp.start, cell.date)] ?? 'rest';
                const n = slotNeeds(e.rules, bs, dt, cell.meal);
                return (
                  n === null || fitRecipe(recipePortions(r, e.rules, bs, inp.categoryOfFood), n).ok
                );
              });
            expect(eligible(r, cell, prepared, inp.household).ok).toBe(oracle);
          }
        }
      }),
      { seed: 36, numRuns: 200 },
    );
  }, 60_000);
});
