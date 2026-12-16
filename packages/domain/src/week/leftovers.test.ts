// 032c: stored weeks with leftovers (loader, snapshot, swap of cooks and leftovers, projection).
import { describe, expect, it } from 'vitest';
import { days, recipe } from '../../test/arbitraries/planner';
import {
  A,
  B,
  draftOf,
  MEMBER_IDS,
  plannerInput,
  RECIPES,
  servingsOf,
  START,
} from '../../test/arbitraries/week';
import { addDays } from '../dates';
import { DEFAULT_SHARING } from '../household/visibility';
import { checkAll, isWeekValid } from '../planner';
import { cellKey } from '../planner/cells';
import { cooksForOf } from '../planner/leftovers';
import type { PlannedMeal, PlannerInput } from '../planner/types';
import {
  applySwap,
  defaultEater,
  forCheck,
  loadPersonWeekDoc,
  loadWeekDoc,
  splitDraft,
  swapOptions,
  weekViewFor,
  withLeftoverSnapshot,
  type PersonWeekDoc,
  type WeekDoc,
} from '.';

const MORE = [
  ...RECIPES,
  recipe('r-004', { totalMinutes: 20 }),
  recipe('r-005', { totalMinutes: 10, protein: 'legumes' }),
  recipe('r-006', { totalMinutes: 25, protein: 'eggs' }),
];

const D = (i: number) => addDays(START, i);
const MON_D = cellKey(D(0), 'dinner', 'shared', null);
const TUE_BOX = cellKey(D(1), 'lunch', 'lunchbox', A);
const WED_L = cellKey(D(2), 'lunch', 'shared', null);
const WED_D = cellKey(D(2), 'dinner', 'shared', null);

/**
 * Tuesday lunch: A takes a lunch box, B eats alone. Wednesday dinner has no cooking time. So Monday
 * dinner covers A's lunch box, and Wednesday lunch covers Wednesday dinner (everyMeal, 2 fridge days).
 */
function leftoverInput(o: Partial<PlannerInput> = {}): PlannerInput {
  return plannerInput({
    days: days([A, B], (i) =>
      i === 1
        ? { lunch: { diners: [B], lunchboxes: [A], cook: B } }
        : i === 2
          ? { dinner: { minutes: 0 } }
          : {},
    ),
    recipes: MORE,
    ...o,
  });
}

function build(inp: PlannerInput = leftoverInput(), accepts: Record<string, boolean> = {}) {
  const draft = draftOf(inp);
  return { inp, ...splitDraft(draft, inp.days, servingsOf(draft, inp), accepts) };
}

const meal = (doc: Pick<WeekDoc, 'meals'>, key: string): PlannedMeal => {
  const m = doc.meals.find((x) => x.key === key);
  if (!m) throw new Error(`no meal ${key}`);
  return m;
};

const derived = (doc: Pick<WeekDoc, 'meals'>) => doc.meals.map((m) => m.cooksFor);

describe('fixture (032a groups as 032c stores them)', () => {
  it('Monday dinner covers A’s lunch box and Wednesday lunch covers no-time Wednesday dinner', () => {
    const { household } = build();
    expect(meal(household, TUE_BOX).leftoverOf).toBe(MON_D);
    expect(meal(household, WED_D).leftoverOf).toBe(WED_L);
    expect(meal(household, MON_D).cooksFor).toEqual([MON_D, TUE_BOX]);
    expect(meal(household, WED_L).cooksFor).toEqual([WED_L, WED_D]);
    expect(loadWeekDoc(household, MEMBER_IDS).ok).toBe(true);
  });
});

describe('loadWeekDoc: cooksFor is derived (032c)', () => {
  it('a stored cooksFor that differs from cooksForOf(meals) is badKey', () => {
    const { household } = build();
    const cases: ((m: PlannedMeal) => PlannedMeal)[] = [
      (m) => (m.key === MON_D ? { ...m, cooksFor: [MON_D] } : m),
      (m) => (m.key === TUE_BOX ? { ...m, cooksFor: [TUE_BOX] } : m),
      (m) => (m.key === MON_D ? { ...m, cooksFor: [TUE_BOX, MON_D] } : m),
      (m) => (m.key === WED_L ? { ...m, cooksFor: [WED_L, WED_D, TUE_BOX] } : m),
    ];
    for (const f of cases) {
      const r = loadWeekDoc({ ...household, meals: household.meals.map(f) }, MEMBER_IDS);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.issues?.some((i) => i.code === 'badKey')).toBe(true);
    }
  });

  it('a pre-032 doc (every cooksFor [key], no leftovers) still loads', () => {
    const inp = plannerInput({ recipes: MORE });
    const { household } = build(inp);
    expect(household.meals.every((m) => m.leftoverOf === null)).toBe(true);
    expect(household.meals.every((m) => JSON.stringify(m.cooksFor) === JSON.stringify([m.key])));
    expect(loadWeekDoc(household, MEMBER_IDS).ok).toBe(true);
  });
});

describe('PersonWeekDoc.eatsLeftovers snapshot (032c AC8)', () => {
  it('splitDraft stores each member’s value in their own doc only', () => {
    const { persons } = build(leftoverInput(), { [A]: true, [B]: false });
    expect(persons[A]?.eatsLeftovers).toBe(true);
    expect(persons[B]?.eatsLeftovers).toBe(false);
    const none = build();
    expect(Object.keys(none.persons[A] ?? {})).not.toContain('eatsLeftovers');
  });

  it('loadPersonWeekDoc accepts a boolean or no snapshot, and refuses anything else', () => {
    const { persons } = build(leftoverInput(), { [A]: false, [B]: true });
    const a = persons[A];
    if (!a) throw new Error('no doc');
    expect(loadPersonWeekDoc(a, A, START).ok).toBe(true);
    const { eatsLeftovers, ...old } = a;
    expect(eatsLeftovers).toBe(false);
    expect(loadPersonWeekDoc(old, A, START).ok).toBe(true);
    for (const bad of ['yes', 1, null, {}]) {
      const r = loadPersonWeekDoc({ ...a, eatsLeftovers: bad }, A, START);
      expect(r).toMatchObject({ ok: false, issues: [{ code: 'badShape', path: 'eatsLeftovers' }] });
    }
  });

  it('withLeftoverSnapshot reads the snapshot, never the current preference (absent = accepts)', () => {
    const eaters = [
      { ...defaultEater(A, null), acceptsLeftovers: false },
      { ...defaultEater(B, null), acceptsLeftovers: false },
    ];
    const snap: Record<string, Pick<PersonWeekDoc, 'eatsLeftovers'>> = {
      [A]: { eatsLeftovers: true },
      [B]: {},
    };
    const out = withLeftoverSnapshot(eaters, snap);
    expect(out[0]?.acceptsLeftovers).toBe(true);
    expect(out[1]).not.toHaveProperty('acceptsLeftovers');
    expect(withLeftoverSnapshot(eaters, {}).every((e) => !('acceptsLeftovers' in e))).toBe(true);
  });

  it('generated with B declining, B never eats a leftover, and the snapshot gate still passes', () => {
    const accepting = leftoverInput();
    const inp = {
      ...accepting,
      eaters: accepting.eaters.map((e) =>
        e.memberId === B ? { ...e, acceptsLeftovers: false } : e,
      ),
    };
    const { household, persons } = build(inp, { [A]: true, [B]: false });
    expect(household.meals.some((m) => m.leftoverOf !== null)).toBe(true);
    for (const m of household.meals) if (m.leftoverOf !== null) expect(m.eaters).not.toContain(B);
    const gate = { ...accepting, eaters: withLeftoverSnapshot(accepting.eaters, persons) };
    expect(isWeekValid(checkAll(...forCheck(household, persons), gate))).toBe(true);
  });
});

describe('swap of cooks and leftovers (032c AC8)', () => {
  it('on a cook, every option is valid for the whole group, and the leftovers follow', () => {
    const { inp, household, persons } = build();
    const options = swapOptions(inp, household, persons, MON_D, B) ?? [];
    expect(options.length).toBeGreaterThan(0);
    // The leftover is A's lunch box: only packable dishes can follow it.
    const packable = new Set(MORE.filter((r) => r.tags.includes('packable')).map((r) => r.id));
    expect(options.every((id) => packable.has(id))).toBe(true);
    for (const id of options) {
      const r = applySwap(inp, household, persons, MEMBER_IDS, MON_D, B, id, {});
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(meal(r.household, MON_D)).toMatchObject({ recipeId: id, leftoverOf: null });
      expect(meal(r.household, TUE_BOX)).toMatchObject({
        recipeId: id,
        leftoverOf: MON_D,
        cooksFor: [],
        why: ['leftover'],
      });
      expect(meal(r.household, MON_D).cooksFor).toEqual([MON_D, TUE_BOX]);
      expect(derived(r.household)).toEqual(cooksForOf(r.household.meals));
      // The lunch box is sized again for its own slot.
      expect(r.household.servings.filter((s) => s.mealKey === TUE_BOX)).toHaveLength(1);
      const all = { ...persons, ...r.persons };
      expect(isWeekValid(checkAll(...forCheck(r.household, all), inp))).toBe(true);
      expect(loadWeekDoc(r.household, MEMBER_IDS).ok).toBe(true);
    }
  });

  it('a no-time leftover follows its cook too', () => {
    const { inp, household, persons } = build();
    const [id] = swapOptions(inp, household, persons, WED_L, A) ?? [];
    if (id === undefined) throw new Error('no option');
    const r = applySwap(inp, household, persons, MEMBER_IDS, WED_L, A, id, {});
    if (!r.ok) throw new Error(r.error);
    expect(meal(r.household, WED_D)).toMatchObject({ recipeId: id, leftoverOf: WED_L });
  });

  it('a cook whose leftover would be past the fridge days needs a dish that freezes', () => {
    // Tuesday dinner and Wednesday lunch out, Wednesday dinner with no time, 1 fridge day and the freezer on: Wednesday
    // can only be Monday lunch's leftover (2 days), from the freezer.
    const base = leftoverInput({
      days: days([A, B], (i) =>
        i === 1
          ? {
              lunch: { diners: [B], lunchboxes: [A], cook: B },
              dinner: { diners: [], out: [A, B], cook: null, minutes: 0 },
            }
          : i === 2
            ? { lunch: { diners: [], out: [A, B], cook: null }, dinner: { minutes: 0 } }
            : {},
      ),
      recipes: [
        ...MORE,
        recipe('r-007', { tags: ['packable', 'freezes'] }),
        recipe('r-008', { tags: ['freezes'], protein: 'eggs' }),
      ],
    });
    const inp = {
      ...base,
      household: {
        ...base.household,
        rhythm: { ...base.household.rhythm, fridgeDays: 1, useFreezer: true },
      },
    };
    const { household, persons } = build(inp);
    const MON_L = cellKey(D(0), 'lunch', 'shared', null);
    expect(meal(household, WED_D).leftoverOf).toBe(MON_L);
    const options = swapOptions(inp, household, persons, MON_L, A) ?? [];
    expect(options.length).toBeGreaterThan(0);
    for (const id of options)
      expect(inp.recipes.find((r) => r.id === id)?.tags.includes('freezes')).toBe(true);
  });

  it('on a leftover lunch box, options are fresh dishes and the write detaches it', () => {
    const { inp, household, persons } = build();
    const options = swapOptions(inp, household, persons, TUE_BOX, A) ?? [];
    expect(options.length).toBeGreaterThan(0);
    const [id] = options;
    if (id === undefined) throw new Error('no option');
    const r = applySwap(inp, household, persons, MEMBER_IDS, TUE_BOX, A, id, {});
    if (!r.ok) throw new Error(r.error);
    expect(meal(r.household, TUE_BOX)).toMatchObject({
      recipeId: id,
      leftoverOf: null,
      cooksFor: [TUE_BOX],
    });
    expect(meal(r.household, TUE_BOX).why).not.toContain('leftover');
    expect(meal(r.household, MON_D).cooksFor).toEqual([MON_D]);
    expect(meal(r.household, MON_D).recipeId).toBe(meal(household, MON_D).recipeId);
    expect(r.undo).toBe(false);
    expect(loadWeekDoc(r.household, MEMBER_IDS).ok).toBe(true);
  });

  it('a no-time leftover that is not a lunch box offers nothing (it cannot be cooked there)', () => {
    const { inp, household, persons } = build();
    expect(swapOptions(inp, household, persons, WED_D, A)).toEqual([]);
    const any = MORE[0]?.id ?? '';
    expect(applySwap(inp, household, persons, MEMBER_IDS, WED_D, A, any, {})).toEqual({
      ok: false,
      error: 'notAnOption',
    });
  });

  it('BLOCKING (032a S4): after a new allergy, the affected member swaps a cook out with all its leftovers', () => {
    const { inp, household, persons } = build();
    const dish = meal(household, WED_L).recipeId;
    if (dish === null) throw new Error('unfilled');
    // B now never eats Wednesday lunch's dish (stored week unchanged): the cook and its leftover break.
    const now = {
      ...inp,
      eaters: inp.eaters.map((e) => (e.memberId === B ? { ...e, blocked: [dish] } : e)),
    };
    const before = checkAll(...forCheck(household, persons), now);
    expect(before.personal[B]?.some((v) => v.key === WED_D)).toBe(true);
    const options = swapOptions(now, household, persons, WED_L, B) ?? [];
    expect(options.length).toBeGreaterThan(0);
    const [id] = options;
    if (id === undefined) throw new Error('no option');
    const r = applySwap(now, household, persons, MEMBER_IDS, WED_L, B, id, {});
    if (!r.ok) throw new Error(r.error);
    expect(meal(r.household, WED_D)).toMatchObject({ recipeId: id, leftoverOf: WED_L });
    const after = checkAll(...forCheck(r.household, { ...persons, ...r.persons }), now);
    expect(after.personal[B]?.filter((v) => v.key === WED_L || v.key === WED_D) ?? []).toEqual([]);
  });

  it('the stored cooksFor is never trusted: the write derives it from leftoverOf', () => {
    const { inp, household, persons } = build();
    const [id] = swapOptions(inp, household, persons, TUE_BOX, A) ?? [];
    if (id === undefined) throw new Error('no option');
    const r = applySwap(inp, household, persons, MEMBER_IDS, TUE_BOX, A, id, {});
    if (!r.ok) throw new Error(r.error);
    expect(derived(r.household)).toEqual(cooksForOf(r.household.meals));
  });
});

describe('weekViewFor cooksFor projection (032c privacy)', () => {
  it('twin run: with A’s meal names off, B’s bytes do not depend on A’s lunch-box dish', () => {
    const { household, persons } = build();
    const members = [
      { id: A, displayName: 'A', sharing: { ...DEFAULT_SHARING, personalMeals: false } },
      { id: B, displayName: 'B', sharing: DEFAULT_SHARING },
    ];
    // Twin: A's lunch box is a fresh, different dish (so Monday's cook covers only itself).
    const other = MORE.find(
      (r) => r.id !== meal(household, TUE_BOX).recipeId && r.tags.includes('packable'),
    );
    if (!other) throw new Error('no other dish');
    const meals = household.meals.map((m) =>
      m.key === TUE_BOX
        ? { ...m, recipeId: other.id, leftoverOf: null, why: ['known' as const] }
        : m,
    );
    const covers = cooksForOf(meals);
    const twin: WeekDoc = {
      ...household,
      meals: meals.map((m, i) => ({ ...m, cooksFor: [...(covers[i] ?? [])] })),
    };
    expect(loadWeekDoc(twin, MEMBER_IDS).ok).toBe(true);
    const viewB = (doc: WeekDoc) =>
      JSON.stringify(weekViewFor(B, doc, persons[B] ?? null, members));
    expect(viewB(twin)).toBe(viewB(household));
    const shared = weekViewFor(B, household, persons[B] ?? null, members).meals.find(
      (m) => m.key === MON_D,
    );
    expect(shared?.cooksFor).toEqual([MON_D]);
    // A sees their own lunch box in the cook's list.
    const own = weekViewFor(A, household, persons[A] ?? null, members).meals.find(
      (m) => m.key === MON_D,
    );
    expect(own?.cooksFor).toEqual([MON_D, TUE_BOX]);
    // With A's meal names shared, B sees the full list.
    const open = members.map((m) => ({ ...m, sharing: DEFAULT_SHARING }));
    expect(
      weekViewFor(B, household, persons[B] ?? null, open).meals.find((m) => m.key === MON_D)
        ?.cooksFor,
    ).toEqual([MON_D, TUE_BOX]);
  });

  it('the snapshot never reaches a view', () => {
    const { household, persons } = build(leftoverInput(), { [A]: false, [B]: false });
    const members = MEMBER_IDS.map((id) => ({ id, displayName: id, sharing: DEFAULT_SHARING }));
    for (const id of MEMBER_IDS)
      expect(
        JSON.stringify(weekViewFor(id, household, persons[id] ?? null, members)),
      ).not.toContain('eatsLeftovers');
  });
});
