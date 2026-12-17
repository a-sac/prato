import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { plannerInputArb } from '../../test/arbitraries/planner';
import { addDays } from '../dates';
import { generateWeek } from '../planner/generate';
import type { PlannedMeal, WeekPlanDraft } from '../planner/types';
import { sampleDays, sampleView, type SampleRecipe } from './sample';

const START = '2026-03-09';

function cell(
  date: string,
  meal: 'lunch' | 'dinner',
  kind: PlannedMeal['kind'],
  eaters: string[],
  recipeId: string | null,
): PlannedMeal {
  return {
    key: `${date}:${meal}:${kind}:${kind === 'shared' ? 'all' : (eaters[0] ?? 'all')}`,
    date,
    meal,
    kind,
    eaters,
    cook: eaters[0] ?? null,
    minutes: 30,
    recipeId,
    leftoverOf: null,
    cooksFor: [],
    why: recipeId === null ? [] : ['known'],
    ...(recipeId === null ? { unfilled: 'noEligibleRecipe' as const } : {}),
  };
}

const NAMES: ReadonlyMap<string, SampleRecipe> = new Map([
  ['r-house', { name: 'Arroz de pato', known: true }],
  ['r-other', { name: 'Sopa da casa', known: true }],
  ['bank:ideia', { name: 'Ideia nova', known: false }],
  ['r-solo', { name: 'Prato só de um', known: true }],
]);

describe('sampleView (028g AC15)', () => {
  it('projects shared cells only, by day, with names and known/new counts', () => {
    const draft: Pick<WeekPlanDraft, 'start' | 'meals'> = {
      start: START,
      meals: [
        cell(START, 'lunch', 'shared', ['a', 'b'], 'r-house'),
        cell(START, 'lunch', 'lunchbox', ['a'], 'r-solo'),
        cell(START, 'dinner', 'individual', ['b'], 'r-solo'),
        cell(addDays(START, 1), 'lunch', 'shared', ['a', 'b'], 'bank:ideia'),
        cell(addDays(START, 1), 'dinner', 'shared', ['a', 'b'], null),
        cell(addDays(START, 2), 'dinner', 'shared', ['a', 'b'], 'r-house'),
        cell(addDays(START, 3), 'dinner', 'shared', ['a', 'b'], 'r-other'),
      ],
    };
    expect(sampleView(draft, NAMES, 2)).toEqual({
      start: START,
      people: 2,
      days: [
        { date: START, meals: [{ meal: 'lunch', name: 'Arroz de pato' }] },
        {
          date: addDays(START, 1),
          meals: [
            { meal: 'lunch', name: 'Ideia nova' },
            { meal: 'dinner', name: null },
          ],
        },
        { date: addDays(START, 2), meals: [{ meal: 'dinner', name: 'Arroz de pato' }] },
        { date: addDays(START, 3), meals: [{ meal: 'dinner', name: 'Sopa da casa' }] },
        { date: addDays(START, 4), meals: [] },
        { date: addDays(START, 5), meals: [] },
        { date: addDays(START, 6), meals: [] },
      ],
      known: 2,
      new: 1,
    });
  });

  it('a recipe without a name is shown as no suggestion and counted nowhere', () => {
    const draft = { start: START, meals: [cell(START, 'lunch', 'shared', ['a', 'b'], 'r-gone')] };
    const view = sampleView(draft, NAMES, 2);
    expect(view.days[0]?.meals).toEqual([{ meal: 'lunch', name: null }]);
    expect(view.known).toBe(0);
    expect(view.new).toBe(0);
  });

  const caseArb = plannerInputArb.map((inp) => {
    const r = generateWeek(inp);
    if (!r.ok) throw new Error('invalid input');
    const names = new Map<string, SampleRecipe>(
      inp.recipes.map((rc) => [rc.id, { name: `Nome ${rc.id}`, known: rc.known }]),
    );
    return { draft: r.value, names, people: inp.eaters.length };
  });

  it('property: 7 consecutive days, one entry per shown cell, names only from shown picks', () => {
    fc.assert(
      fc.property(caseArb, ({ draft, names, people }) => {
        const view = sampleView(draft, names, people);
        expect(view.days.map((d) => d.date)).toEqual(
          Array.from({ length: 7 }, (_, i) => addDays(draft.start, i)),
        );
        // Shared cells only; a one-person household's cells are all its own.
        const shared = draft.meals.filter((m) => people <= 1 || m.kind === 'shared');
        expect(view.days.flatMap((d) => d.meals)).toHaveLength(shared.length);
        const sharedNames = new Set(
          shared.flatMap((m) => (m.recipeId === null ? [] : [names.get(m.recipeId)?.name])),
        );
        for (const m of view.days.flatMap((d) => d.meals))
          if (m.name !== null) expect(sharedNames.has(m.name)).toBe(true);
        const ids = new Set(shared.flatMap((m) => (m.recipeId === null ? [] : [m.recipeId])));
        expect(view.known + view.new).toBe(ids.size);
        // Closed shape: no key, code, why, eater or servings ever leaves the projection.
        const keys = new Set<string>();
        JSON.stringify(view, (k, v: unknown) => {
          if (k !== '' && Number.isNaN(Number(k))) keys.add(k);
          return v;
        });
        const allowed = [
          'date',
          'days',
          'known',
          'meal',
          'meals',
          'name',
          'new',
          'people',
          'start',
        ];
        for (const k of keys) expect(allowed).toContain(k);
      }),
      { numRuns: 200 },
    );
  });

  it('property: single-eater cells never change the projection with two or more people', () => {
    fc.assert(
      fc.property(caseArb, fc.string(), ({ draft, names }, other) => {
        const people = 2;
        const changed = {
          ...draft,
          meals: draft.meals.map((m) =>
            m.kind === 'shared' ? m : { ...m, recipeId: `x-${other}`, why: [] },
          ),
        };
        expect(sampleView(changed, names, people)).toEqual(sampleView(draft, names, people));
      }),
      { numRuns: 200 },
    );
  });

  it('a one-person household sees its own cells (individual and lunch box)', () => {
    const draft = {
      start: START,
      meals: [
        cell(START, 'lunch', 'lunchbox', ['c'], 'r-solo'),
        cell(START, 'dinner', 'individual', ['c'], 'bank:ideia'),
        cell(addDays(START, 1), 'dinner', 'individual', ['c'], null),
      ],
    };
    const view = sampleView(draft, NAMES, 1);
    expect(view.people).toBe(1);
    expect(view.days[0]?.meals).toEqual([
      { meal: 'lunch', name: 'Prato só de um' },
      { meal: 'dinner', name: 'Ideia nova' },
    ]);
    expect(view.days[1]?.meals).toEqual([{ meal: 'dinner', name: null }]);
    expect(view.known).toBe(1);
    expect(view.new).toBe(1);
  });
});

describe('sampleDays (028g)', () => {
  const inputArb = plannerInputArb.filter((inp) => generateWeek(inp).ok);

  it('property: a one-person household keeps every day as is', () => {
    fc.assert(
      fc.property(inputArb, (inp) => {
        expect(sampleDays(inp.days, 1)).toBe(inp.days);
      }),
      { numRuns: 200 },
    );
  });

  it('property: with two or more people the planner places shared cells only, the same ones', () => {
    fc.assert(
      fc.property(inputArb, fc.integer({ min: 2, max: 6 }), (inp, people) => {
        const days = sampleDays(inp.days, people);
        const full = generateWeek(inp);
        const r = generateWeek({ ...inp, days });
        if (!r.ok || !full.ok) throw new Error('invalid input');
        expect(r.value.meals.every((m) => m.kind === 'shared')).toBe(true);
        const keys = (ms: readonly PlannedMeal[]) =>
          ms.filter((m) => m.kind === 'shared').map((m) => m.key);
        expect(r.value.meals.map((m) => m.key)).toEqual(keys(full.value.meals));
      }),
      { numRuns: 200 },
    );
  });

  it('clears lone diners and lunch boxes, keeps shared meals', () => {
    const meal = (diners: string[], lunchboxes: string[] = []) => ({
      attendance: {},
      diners,
      lunchboxes,
      out: [],
      cook: diners[0] ?? null,
      minutes: 30,
      quick: false,
    });
    const day = {
      date: START,
      weekday: 0 as const,
      holiday: false,
      away: false,
      meals: { lunch: meal(['a'], ['b']), dinner: meal(['a', 'b']) },
    };
    const [out] = sampleDays([day], 2);
    expect(out?.meals.lunch.diners).toEqual([]);
    expect(out?.meals.lunch.lunchboxes).toEqual([]);
    expect(out?.meals.dinner).toEqual(day.meals.dinner);
  });

  it('three members: a meal two eat at home keeps its diners and drops the third one’s lunch box', () => {
    const meal = (diners: string[], lunchboxes: string[] = []) => ({
      attendance: {},
      diners,
      lunchboxes,
      out: [],
      cook: diners[0] ?? null,
      minutes: 30,
      quick: false,
    });
    const day = {
      date: START,
      weekday: 0 as const,
      holiday: false,
      away: false,
      meals: { lunch: meal(['a', 'b'], ['c']), dinner: meal(['c'], ['a']) },
    };
    const [out] = sampleDays([day], 3);
    expect(out?.meals.lunch).toEqual({ ...day.meals.lunch, lunchboxes: [] });
    expect(out?.meals.dinner.diners).toEqual([]);
    expect(out?.meals.dinner.lunchboxes).toEqual([]);
  });
});
