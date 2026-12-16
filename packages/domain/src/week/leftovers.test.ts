// 032c: stored weeks with leftovers (loader, snapshot, swap of cooks and leftovers, projection).
import { describe, expect, it } from 'vitest';
import { days, eater, PLAN, recipe } from '../../test/arbitraries/planner';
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
import { prepareEaters } from '../planner/eligible';
import { cellKey } from '../planner/cells';
import { cooksForOf } from '../planner/leftovers';
import type { PlannedMeal, PlannerInput, PlannerRecipe, WeekCheck } from '../planner/types';
import {
  applySwap,
  contextDrift,
  defaultEater,
  forCheck,
  loadPersonWeekDoc,
  loadWeekDoc,
  splitDraft,
  swapOptions,
  weekViewFor,
  withLeftoverSnapshot,
  withRhythmSnapshot,
  type PersonWeekDoc,
  type WeekDoc,
} from '.';
import { introduced } from './swap';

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

function build(
  inp: PlannerInput = leftoverInput(),
  accepts: Record<string, boolean> = {},
  rhythm?: PlannerInput['household']['rhythm'],
) {
  const draft = draftOf(inp);
  return { inp, ...splitDraft(draft, inp.days, servingsOf(draft, inp), accepts, rhythm) };
}

/** Dishes with no fish in them (chicken), so safe under a fish allergy. */
const NO_FISH = [
  { key: 'a', foodId: 'f-rice', grams: 400 },
  { key: 'b', foodId: 'f-chicken', grams: 200 },
  { key: 'c', foodId: 'f-oil', grams: 20 },
];
const safe = (id: string, o: Partial<PlannerRecipe> = {}) =>
  recipe(id, { protein: 'poultry', ingredients: NO_FISH, ...o });

/**
 * `inp` with B allergic to fish (added after the week was stored); every dish with fish in it says
 * so in `contains`, as the server derives it from the ingredients.
 */
const fishAllergyForB = (inp: PlannerInput): PlannerInput => ({
  ...inp,
  recipes: inp.recipes.map((r) =>
    r.ingredients.some((i) => i.foodId === 'f-fish') ? { ...r, contains: ['fish'] } : r,
  ),
  eaters: inp.eaters.map((e) =>
    e.memberId === B ? { ...e, sensitivities: [{ id: 'fish', level: 'allergy' }] } : e,
  ),
});

const meal = (doc: Pick<WeekDoc, 'meals'>, key: string): PlannedMeal => {
  const m = doc.meals.find((x) => x.key === key);
  if (!m) throw new Error(`no meal ${key}`);
  return m;
};

/**
 * Tuesday dinner and Wednesday lunch out, Wednesday dinner with no time: Wednesday dinner can only
 * be a Monday cook's leftover (2 days old).
 */
function frozenInput(fridgeDays: number, useFreezer: boolean): PlannerInput {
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
  return {
    ...base,
    household: { ...base.household, rhythm: { ...base.household.rhythm, fridgeDays, useFreezer } },
  };
}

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
    expect(
      household.meals.every((m) => JSON.stringify(m.cooksFor) === JSON.stringify([m.key])),
    ).toBe(true);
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
    const { inp, household, persons } = build(frozenInput(1, true));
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

  it('the same, with a fish allergy (sensitivities) instead of a blocked dish', () => {
    const { inp, household, persons } = build();
    const dish = inp.recipes.find((r) => r.id === meal(household, WED_L).recipeId);
    // The fixture's Wednesday lunch holds fish, so B's new allergy breaks the cook and its leftover.
    expect(dish?.ingredients.some((i) => i.foodId === 'f-fish')).toBe(true);
    const now = fishAllergyForB({
      ...inp,
      recipes: [...inp.recipes, safe('r-s01'), safe('r-s02')],
    });
    const before = checkAll(...forCheck(household, persons), now);
    expect(before.personal[B]?.some((v) => v.key === WED_L)).toBe(true);
    expect(before.personal[B]?.some((v) => v.key === WED_D)).toBe(true);
    const options = swapOptions(now, household, persons, WED_L, B) ?? [];
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((id) => id === 'r-s01' || id === 'r-s02')).toBe(true);
    const [id] = options;
    if (id === undefined) throw new Error('no option');
    const r = applySwap(now, household, persons, MEMBER_IDS, WED_L, B, id, {});
    if (!r.ok) throw new Error(r.error);
    expect(meal(r.household, WED_D)).toMatchObject({ recipeId: id, leftoverOf: WED_L });
    const after = checkAll(...forCheck(r.household, { ...persons, ...r.persons }), now);
    expect(after.personal[B]?.filter((v) => v.key === WED_L || v.key === WED_D) ?? []).toEqual([]);
  });

  it('the stored cooksFor is never trusted: a stale one fed to applySwap is derived again', () => {
    const { inp, household, persons } = build();
    // Monday dinner's stored cooksFor forgets A's lunch box; the group still comes from leftoverOf.
    const stale: WeekDoc = {
      ...household,
      meals: household.meals.map((m) => (m.key === MON_D ? { ...m, cooksFor: [MON_D] } : m)),
    };
    const [id] = swapOptions(inp, stale, persons, MON_D, B) ?? [];
    if (id === undefined) throw new Error('no option');
    const r = applySwap(inp, stale, persons, MEMBER_IDS, MON_D, B, id, {});
    if (!r.ok) throw new Error(r.error);
    expect(meal(r.household, TUE_BOX)).toMatchObject({ recipeId: id, leftoverOf: MON_D });
    expect(meal(r.household, MON_D).cooksFor).toEqual([MON_D, TUE_BOX]);
    expect(derived(r.household)).toEqual(cooksForOf(r.household.meals));
    expect(loadWeekDoc(r.household, MEMBER_IDS).ok).toBe(true);
  });

  it('a plan eater on a cook and its leftover: both private servings and the leftover’s household serving change', () => {
    // A's plan has the same exchanges at lunch and dinner, so one dish fits the cook and the box.
    const [lunch] = PLAN.slots;
    if (!lunch) throw new Error('no slot');
    const plan = { ...PLAN, slots: [lunch, { ...lunch, kind: 'dinner' as const }] };
    const base = leftoverInput({ eaters: [eater(A, { rules: plan }), eater(B)] });
    const { household, persons } = build(base);
    expect(meal(household, TUE_BOX).leftoverOf).toBe(MON_D);
    // Half the portions per serving: the plan eater needs twice the scale.
    const inp = { ...base, recipes: [...base.recipes, recipe('r-half', { servings: 4 })] };
    expect(swapOptions(inp, household, persons, MON_D, B)).toContain('r-half');
    const r = applySwap(inp, household, persons, MEMBER_IDS, MON_D, B, 'r-half', {});
    if (!r.ok) throw new Error(r.error);
    const servingOf = (doc: PersonWeekDoc | undefined, key: string) =>
      doc?.servings.find((s) => s.key === key);
    for (const key of [MON_D, TUE_BOX]) {
      expect(servingOf(persons[A], key)?.scale).toBe(1);
      expect(servingOf(r.persons[A], key)?.scale).toBe(2);
    }
    const box = (doc: WeekDoc) => doc.servings.filter((s) => s.mealKey === TUE_BOX);
    expect(box(r.household)).not.toEqual(box(household));
    expect(box(r.household)).toEqual([expect.objectContaining({ memberId: A, scale: 2 })]);
  });
});

describe('candidate prefilters (032c): unsafe dishes never spend the check budget', () => {
  const unsafe = (n: number, o: Partial<PlannerRecipe>) =>
    Array.from({ length: n }, (_, i) =>
      recipe(`r-u${String(i).padStart(2, '0')}`, { totalMinutes: 1, ...o }),
    );

  it('25 dishes B is allergic to rank ahead of one safe dish: the safe one is still offered', () => {
    const { inp, household, persons } = build();
    const now = fishAllergyForB({
      ...inp,
      recipes: [...unsafe(25, {}), ...inp.recipes, safe('r-zsafe', { totalMinutes: 50 })],
    });
    expect(swapOptions(now, household, persons, WED_L, B)).toEqual(['r-zsafe']);
    // A cook with no leftovers: only the cook's own eligibility filters them.
    const THU_L = cellKey(D(3), 'lunch', 'shared', null);
    expect(meal(household, THU_L).cooksFor).toEqual([THU_L]);
    expect(swapOptions(now, household, persons, THU_L, B)).toEqual(['r-zsafe']);
  });

  it('25 dishes that cannot follow the cook into A’s lunch box rank ahead: the packable one is offered', () => {
    const { inp, household, persons } = build();
    const now = {
      ...inp,
      recipes: [
        ...unsafe(25, { tags: [] }),
        ...inp.recipes.filter((r) => r.id === meal(household, MON_D).recipeId),
        recipe('r-zpack', { totalMinutes: 50, protein: 'legumes' }),
      ],
    };
    expect(swapOptions(now, household, persons, MON_D, B)).toEqual(['r-zpack']);
  });

  it('25 dishes that do not freeze rank ahead of one that does, for a leftover past the fridge days', () => {
    const { household, persons, inp } = build(frozenInput(1, true));
    const MON_L = cellKey(D(0), 'lunch', 'shared', null);
    expect(meal(household, WED_D).leftoverOf).toBe(MON_L);
    const now = {
      ...inp,
      recipes: [
        ...unsafe(25, { protein: 'legumes' }),
        ...inp.recipes,
        recipe('r-zfreeze', {
          tags: ['packable', 'freezes'],
          totalMinutes: 50,
          protein: 'legumes',
        }),
      ],
    };
    const options = swapOptions(now, household, persons, MON_L, A) ?? [];
    expect(options).toContain('r-zfreeze');
    expect(options.some((id) => id.startsWith('r-u'))).toBe(false);
  });
});

describe('introduced: each eater is judged only on the group cells they eat (028b, 032c)', () => {
  const TUE_B = cellKey(D(1), 'lunch', 'individual', B);
  const WED_SHARED = cellKey(D(2), 'dinner', 'shared', null);
  const cellAt = (
    key: string,
    date: string,
    kind: PlannedMeal['kind'],
    eaters: string[],
    leftoverOf: string | null,
  ): PlannedMeal => ({
    key,
    date,
    meal: key.includes(':lunch:') ? 'lunch' : 'dinner',
    kind,
    eaters,
    cook: eaters[0] ?? null,
    minutes: 30,
    recipeId: 'r-old',
    leftoverOf,
    cooksFor: leftoverOf === null ? [key] : [],
    why: [],
  });
  // B: at most one `spicy` dish a day.
  const plan = {
    ...PLAN,
    rules: [
      ...PLAN.rules,
      {
        kind: 'count' as const,
        id: 'spicy-day',
        subject: { type: 'tag' as const, id: 'spicy' },
        per: 'day' as const,
        max: 1,
        text: 'Picante no máximo 1 vez por dia',
      },
    ],
  };
  const prepared = prepareEaters(plannerInput({ eaters: [eater(A), eater(B, { rules: plan })] }));
  const cook = cellAt(MON_D, D(0), 'shared', [A, B], null);
  const run = (group: PlannedMeal[], before: WeekCheck, after: WeekCheck) =>
    introduced(
      before,
      after,
      { kind: 'cell', meal: cook },
      B,
      prepared,
      { meals: [...group, cellAt(TUE_B, D(1), 'individual', [B], null)], persons: {} },
      recipe('r-old', { tags: ['packable'] }),
      recipe('r-new', { tags: ['packable', 'spicy'] }),
      false,
      group,
    );

  it('B, already over a per-day max on Tuesday, may swap Monday dinner although it covers A’s Tuesday lunch box', () => {
    const group = [cook, cellAt(TUE_BOX, D(1), 'lunchbox', [A], MON_D)];
    const over = { code: 'ruleMax' as const, key: TUE_B, ruleId: 'spicy-day' };
    const check: WeekCheck = { shared: [], personal: { [B]: [over] } };
    expect(run(group, check, check).personal).toEqual({});
  });

  it('a stored violation on a follower B eats still counts (the written keys are B’s)', () => {
    const group = [cook, cellAt(WED_SHARED, D(2), 'shared', [A, B], MON_D)];
    const stale = { code: 'sensitivity' as const, key: WED_SHARED };
    const check: WeekCheck = { shared: [], personal: { [B]: [stale] } };
    expect(run(group, check, check).personal).toEqual({ [B]: [stale] });
  });

  it('a per-day overage on the date of a follower B eats counts too', () => {
    const group = [cook, cellAt(WED_SHARED, D(2), 'shared', [A, B], MON_D)];
    const over = { code: 'ruleMax' as const, key: WED_SHARED, ruleId: 'spicy-day' };
    const check: WeekCheck = { shared: [], personal: { [B]: [over] } };
    expect(run(group, check, check).personal).toEqual({ [B]: [over] });
  });
});

describe('leftoverRhythm snapshot (032c S2)', () => {
  it('splitDraft stores fridge days and freezer use only; absent without a rhythm', () => {
    const inp = leftoverInput();
    const { household } = build(inp, {}, inp.household.rhythm);
    expect(household.leftoverRhythm).toEqual({ fridgeDays: 2, useFreezer: false });
    expect(Object.keys(build().household)).not.toContain('leftoverRhythm');
  });

  it('loadWeekDoc accepts the snapshot or none, and fails closed on anything malformed', () => {
    const inp = leftoverInput();
    const { household } = build(inp, {}, inp.household.rhythm);
    expect(loadWeekDoc(household, MEMBER_IDS).ok).toBe(true);
    const { leftoverRhythm, ...old } = household;
    expect(leftoverRhythm).toBeDefined();
    expect(loadWeekDoc(old, MEMBER_IDS).ok).toBe(true);
    const bad: [unknown, string][] = [
      [null, 'leftoverRhythm'],
      [{ fridgeDays: 2 }, 'leftoverRhythm'],
      [{ fridgeDays: 2, useFreezer: false, kind: 'batch' }, 'leftoverRhythm'],
      [{ fridgeDays: 0, useFreezer: false }, 'leftoverRhythm.fridgeDays'],
      [{ fridgeDays: 5, useFreezer: false }, 'leftoverRhythm.fridgeDays'],
      [{ fridgeDays: 1.5, useFreezer: false }, 'leftoverRhythm.fridgeDays'],
      [{ fridgeDays: '2', useFreezer: false }, 'leftoverRhythm.fridgeDays'],
      [{ fridgeDays: 2, useFreezer: 'yes' }, 'leftoverRhythm.useFreezer'],
    ];
    for (const [v, path] of bad) {
      const r = loadWeekDoc({ ...household, leftoverRhythm: v }, MEMBER_IDS);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.issues?.map((i) => i.path)).toEqual([path]);
    }
  });

  it('withRhythmSnapshot uses the snapshot, else the current rhythm', () => {
    const current = { ...leftoverInput().household };
    const lowered = { ...current, rhythm: { ...current.rhythm, fridgeDays: 1, useFreezer: true } };
    const out = withRhythmSnapshot(lowered, {
      leftoverRhythm: { fridgeDays: 3, useFreezer: false },
    });
    expect(out.rhythm).toEqual({ ...current.rhythm, fridgeDays: 3, useFreezer: false });
    expect(out.equipment).toEqual(current.equipment);
    expect(withRhythmSnapshot(lowered, {})).toBe(lowered);
  });

  it('contextDrift reports a changed fridge days or freezer use; an old doc never drifts on it', () => {
    const inp = leftoverInput();
    const { household } = build(inp, {}, inp.household.rhythm);
    const same = { fridgeDays: 2, useFreezer: false };
    expect(contextDrift(household, household.days, START, same)).toBe(false);
    expect(contextDrift(household, household.days, START)).toBe(false);
    expect(contextDrift(household, household.days, START, { ...same, fridgeDays: 1 })).toBe(true);
    expect(contextDrift(household, household.days, START, { ...same, useFreezer: true })).toBe(
      true,
    );
    const { leftoverRhythm, ...old } = household;
    expect(leftoverRhythm).toBeDefined();
    expect(contextDrift(old, household.days, START, { fridgeDays: 1, useFreezer: true })).toBe(
      false,
    );
  });

  it('generated with 2 fridge days, lowered to 1, then an allergy: the cook still offers safe dishes and the group swap succeeds', () => {
    const gen = frozenInput(2, false);
    const { household, persons } = build(gen, {}, gen.household.rhythm);
    const root = meal(household, WED_D).leftoverOf;
    if (root === null) throw new Error('no leftover');
    const age = Number(D(2).slice(-2)) - Number(meal(household, root).date.slice(-2));
    expect(age).toBe(2);
    const lowered = {
      ...gen.household,
      rhythm: { ...gen.household.rhythm, fridgeDays: 1 },
    };
    const now = fishAllergyForB({
      ...gen,
      household: lowered,
      recipes: [...gen.recipes, safe('r-s01'), safe('r-s02', { protein: 'eggs' })],
    });
    // With the current rhythm the stored leftover is past its fridge days: nothing could follow it.
    expect(swapOptions(now, household, persons, root, B)).toEqual([]);
    const gate = { ...now, household: withRhythmSnapshot(now.household, household) };
    const options = swapOptions(gate, household, persons, root, B) ?? [];
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((id) => id.startsWith('r-s'))).toBe(true);
    const [id] = options;
    if (id === undefined) throw new Error('no option');
    const r = applySwap(gate, household, persons, MEMBER_IDS, root, B, id, {});
    if (!r.ok) throw new Error(r.error);
    expect(meal(r.household, WED_D)).toMatchObject({ recipeId: id, leftoverOf: root });
    expect(r.household.leftoverRhythm).toEqual({ fridgeDays: 2, useFreezer: false });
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
