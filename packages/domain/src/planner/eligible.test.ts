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

  it('fails closed for an eater it does not know', () => {
    const inp = input();
    const cell = { ...cellOf(inp, LUNCH), eaters: ['m-a', 'm-x'] };
    expect(eligible(recipe('r-001'), cell, prepareEaters(inp), inp.household)).toEqual({
      ok: false,
      reason: 'notForEveryone',
    });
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
                  !e.sensitivities.some((s) => s.level !== 'smallOk' && r.contains.includes(s.id)),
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
