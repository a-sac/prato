import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { recipe } from '../../test/arbitraries/planner';
import { RUNS } from '../../test/arbitraries/servings';
import {
  A,
  B,
  draftOf,
  MEMBER_IDS,
  PLAN,
  plannerInput,
  RECIPES,
  servingsOf,
  START,
  weekCaseArb,
} from '../../test/arbitraries/week';
import { addDays } from '../dates';
import type { PlanRulesContent } from '../plan-rules/types';
import { cellKey } from '../planner/cells';
import { checkAll, isWeekValid } from '../planner';
import { personalKey } from '../planner/personal';
import type { Eater, PersonalMeal, PlannedMeal, PlannerInput, WeekCheck } from '../planner/types';
import {
  applySwap,
  defaultEater,
  forCheck,
  loadPersonWeekDoc,
  loadWeekDoc,
  PLAN_FITS,
  planFitsOf,
  setApproval,
  splitDraft,
  SWAP_LIMITS,
  swapGate,
  swapOptions,
  swapTarget,
  type PersonWeekDoc,
  type WeekDoc,
} from '.';
import { introduced } from './swap';

const MORE = [
  ...RECIPES,
  recipe('r-004', { totalMinutes: 20 }),
  recipe('r-005', { totalMinutes: 10, protein: 'legumes' }),
  recipe('r-bfast2', { meals: [], tags: ['breakfast'], totalMinutes: 10, servings: 1 }),
  recipe('r-bfast3', { meals: [], tags: ['breakfast'], totalMinutes: 40, servings: 1 }),
];

function build(inp: PlannerInput = plannerInput({ recipes: MORE })) {
  const draft = draftOf(inp);
  return { inp, ...splitDraft(draft, inp.days, servingsOf(draft, inp)) };
}

const SHARED = cellKey(addDays(START, 2), 'dinner', 'shared', null);
const A_BOX = cellKey(START, 'lunch', 'lunchbox', A);
const B_ALONE = cellKey(START, 'lunch', 'individual', B);
const A_BREAKFAST = personalKey(addDays(START, 2), 'breakfast', A);

const meal = (doc: WeekDoc, key: string) => {
  const m = doc.meals.find((x) => x.key === key);
  if (!m) throw new Error(`no meal ${key}`);
  return m;
};

const validWith = (
  inp: PlannerInput,
  doc: WeekDoc,
  persons: Readonly<Record<string, PersonWeekDoc>>,
  key: string,
  id: string,
) => {
  // A cook's leftovers follow it (032c).
  const meals = doc.meals.map((m) =>
    m.key === key
      ? { ...m, recipeId: id, leftoverOf: null }
      : m.leftoverOf === key
        ? { ...m, recipeId: id }
        : m,
  );
  const ps = Object.fromEntries(
    Object.entries(persons).map(([pid, p]) => [
      pid,
      {
        ...p,
        meals: p.meals.map((m) => (m.key === key ? { ...m, recipeId: id, items: [] } : m)),
      },
    ]),
  );
  return isWeekValid(checkAll(...forCheck({ meals }, ps), inp));
};

describe('swapTarget / swapOptions (033d)', () => {
  it('AC9: a shared cell offers eligible recipes other than the current one, each valid', () => {
    const { inp, household, persons } = build();
    const current = meal(household, SHARED).recipeId;
    const options = swapOptions(inp, household, persons, SHARED, A);
    expect(options).not.toBeNull();
    expect(options?.length).toBeGreaterThan(0);
    expect(options?.length).toBeLessThanOrEqual(SWAP_LIMITS.options);
    expect(options).not.toContain(current);
    // Breakfast and snack recipes are not lunches or dinners.
    expect(options).not.toContain('r-bfast');
    for (const id of options ?? [])
      expect(validWith(inp, household, persons, SHARED, id)).toBe(true);
    expect(swapOptions(inp, household, persons, SHARED, B)).toEqual(options);
  });

  it('a dessert-tagged recipe is never offered as a main, and checkAll refuses it (032f)', () => {
    const cake = recipe('r-cake', { tags: ['dessert'], totalMinutes: 5 });
    const { inp, household, persons } = build(plannerInput({ recipes: [...MORE, cake] }));
    expect(swapOptions(inp, household, persons, SHARED, A)).not.toContain('r-cake');
    expect(swapOptions(inp, household, persons, B_ALONE, B)).not.toContain('r-cake');
    expect(validWith(inp, household, persons, SHARED, 'r-cake')).toBe(false);
  });

  it('AC9: lunch boxes only offer packable recipes', () => {
    const { inp, household, persons } = build();
    const options = swapOptions(inp, household, persons, A_BOX, A) ?? [];
    const packable = new Set(MORE.filter((r) => r.tags.includes('packable')).map((r) => r.id));
    expect(options.every((id) => packable.has(id))).toBe(true);
    expect(options).not.toContain('r-002');
  });

  it("AC9: the other member's single-eater cells and personal meals are not found, like an unknown key", () => {
    const { inp, household, persons } = build();
    expect(swapTarget(household, persons, A_BOX, B)).toBeNull();
    expect(swapTarget(household, persons, B_ALONE, A)).toBeNull();
    expect(swapTarget(household, persons, A_BREAKFAST, B)).toBeNull();
    expect(swapTarget(household, persons, 'nope', B)).toBeNull();
    expect(swapOptions(inp, household, persons, A_BOX, B)).toBeNull();
    expect(swapOptions(inp, household, persons, A_BREAKFAST, B)).toBeNull();
    expect(swapOptions(inp, household, persons, 'nope', B)).toBeNull();
    expect(swapTarget(household, persons, A_BOX, A)?.kind).toBe('cell');
    expect(swapTarget(household, persons, A_BREAKFAST, A)?.kind).toBe('personal');
  });

  it('AC9: an own personal meal offers recipes tagged for its slot, quick enough', () => {
    const { inp, household, persons } = build();
    const current = persons[A]?.meals.find((m) => m.key === A_BREAKFAST)?.recipeId;
    const options = swapOptions(inp, household, persons, A_BREAKFAST, A) ?? [];
    const breakfast = ['r-bfast', 'r-bfast2'].filter((id) => id !== current);
    expect(options).toEqual(breakfast);
    // Over the personal time limit.
    expect(options).not.toContain('r-bfast3');
  });

  it('ranks dishes not used elsewhere this week first, then not recent, then fewer minutes', () => {
    const { inp, household, persons } = build();
    const used = new Set(
      household.meals.filter((m) => m.key !== SHARED && m.recipeId !== null).map((m) => m.recipeId),
    );
    const options = swapOptions(inp, household, persons, SHARED, A) ?? [];
    const firstUsed = options.findIndex((id) => used.has(id));
    if (firstUsed >= 0) expect(options.slice(firstUsed).every((id) => used.has(id))).toBe(true);
    const recentInp = {
      ...inp,
      recent: [{ recipeId: options[0] ?? '', date: addDays(START, -1) }],
    };
    const again = swapOptions(recentInp, household, persons, SHARED, A) ?? [];
    expect(again.indexOf(options[0] ?? '')).toBeGreaterThanOrEqual(
      options.indexOf(options[0] ?? ''),
    );
  });
});

describe('swapOptions offered (033d)', () => {
  it('only offers recipes the server lets through, and applySwap refuses the others', () => {
    const { inp, household, persons } = build();
    const all = swapOptions(inp, household, persons, SHARED, A) ?? [];
    const [hidden] = all;
    const offered = (id: string) => id !== hidden;
    const some = swapOptions(inp, household, persons, SHARED, A, SWAP_LIMITS.options, offered);
    expect(some).toEqual(all.filter(offered));
    expect(
      applySwap(inp, household, persons, MEMBER_IDS, SHARED, A, hidden ?? '', {}, offered),
    ).toEqual({ ok: false, error: 'notAnOption' });
  });
});

describe('applySwap (033d)', () => {
  it('AC9: accepts only an eligible candidate, never the current dish', () => {
    const { inp, household, persons } = build();
    const current = meal(household, SHARED).recipeId ?? '';
    expect(applySwap(inp, household, persons, MEMBER_IDS, SHARED, A, current, {})).toEqual({
      ok: false,
      error: 'notAnOption',
    });
    expect(applySwap(inp, household, persons, MEMBER_IDS, SHARED, A, 'r-bfast', {})).toEqual({
      ok: false,
      error: 'notAnOption',
    });
    expect(applySwap(inp, household, persons, MEMBER_IDS, A_BOX, B, 'r-003', {})).toEqual({
      ok: false,
      error: 'notFound',
    });
  });

  it('AC7/AC9: a shared swap replaces the cell and its servings and clears the other approval', () => {
    const { inp, household, persons } = build();
    const approved = setApproval(household, MEMBER_IDS, B, true, START);
    const [id] = swapOptions(inp, approved, persons, SHARED, A) ?? [];
    const r = applySwap(inp, approved, persons, MEMBER_IDS, SHARED, A, id ?? '', {
      [B]: { scale: 2 },
    });
    if (!r.ok) throw new Error(r.error);
    expect(r.kind).toBe('shared');
    expect(meal(r.household, SHARED)).toMatchObject({ recipeId: id, leftoverOf: null });
    expect(r.household.approvedBy).toEqual([]);
    expect(r.household.servings.filter((s) => s.mealKey === SHARED)).toEqual([
      { mealKey: SHARED, memberId: A, scale: 1, components: [] },
      { mealKey: SHARED, memberId: B, scale: 2, components: [] },
    ]);
    // Other cells keep their servings.
    expect(r.household.servings.filter((s) => s.mealKey !== SHARED)).toEqual(
      household.servings.filter((s) => s.mealKey !== SHARED),
    );
    expect(r.persons).toEqual({});
    expect(loadWeekDoc(JSON.parse(JSON.stringify(r.household)), MEMBER_IDS).ok).toBe(true);
    expect(isWeekValid(checkAll(...forCheck(r.household, persons), inp))).toBe(true);
  });

  it("AC7: a swap of one's own lunch box clears nothing", () => {
    const { inp, household, persons } = build();
    const approved = setApproval(household, MEMBER_IDS, B, true, START);
    const [id] = swapOptions(inp, approved, persons, A_BOX, A) ?? [];
    const r = applySwap(inp, approved, persons, MEMBER_IDS, A_BOX, A, id ?? '', {});
    if (!r.ok) throw new Error(r.error);
    expect(r.kind).toBe('lunchbox');
    expect(r.household.approvedBy).toEqual([B]);
  });

  it("AC9: an own personal-meal swap changes only the caller's person doc", () => {
    const { inp, household, persons } = build();
    const [id] = swapOptions(inp, household, persons, A_BREAKFAST, A) ?? [];
    const r = applySwap(inp, household, persons, MEMBER_IDS, A_BREAKFAST, A, id ?? '', {});
    if (!r.ok) throw new Error(r.error);
    expect(r.kind).toBe('personal');
    expect(r.household).toBe(household);
    expect(Object.keys(r.persons)).toEqual([A]);
    const next = r.persons[A];
    expect(next?.meals.find((m) => m.key === A_BREAKFAST)).toMatchObject({
      recipeId: id,
      fit: null,
      items: [],
    });
    expect(loadPersonWeekDoc(JSON.parse(JSON.stringify(next)), A, START).ok).toBe(true);
  });

  it("with a plan, a shared swap recomputes that eater's private serving for the cell", () => {
    const inp = plannerInput({ recipes: MORE }, [defaultEater(A, PLAN), defaultEater(B, null)]);
    const { household, persons } = build(inp);
    // The synthetic recipes are an exact lunch for PLAN.
    const lunch = cellKey(addDays(START, 2), 'lunch', 'shared', null);
    const [id] = swapOptions(inp, household, persons, lunch, B) ?? [];
    expect(id).toBeDefined();
    const r = applySwap(inp, household, persons, MEMBER_IDS, lunch, B, id ?? '', {});
    if (!r.ok) throw new Error(r.error);
    expect(Object.keys(r.persons)).toEqual([A]);
    const serving = r.persons[A]?.servings.find((s) => s.key === lunch);
    expect(serving).toBeDefined();
    expect(r.persons[A]?.meals).toEqual(persons[A]?.meals);
    expect(loadPersonWeekDoc(JSON.parse(JSON.stringify(r.persons[A])), A, START).ok).toBe(true);
    // The response for B never carries A's person doc: only the server writes it.
    expect(JSON.stringify(r.household)).not.toContain('fitsSlot');
  });
});

describe('applySwap accepts only a listed option (033d AC9)', () => {
  it('an eligible, valid recipe ranked below the list is NOT_AN_OPTION, like an ineligible one', () => {
    const quick = Array.from({ length: 12 }, (_, i) =>
      recipe(`r-q${String(i).padStart(2, '0')}`, { totalMinutes: 5 }),
    );
    const inp = plannerInput({ recipes: [...MORE, ...quick] });
    const { household, persons } = build(inp);
    const listed = swapOptions(inp, household, persons, SHARED, A) ?? [];
    expect(listed).toHaveLength(SWAP_LIMITS.options);
    // The slowest lunch/dinner dish ranks after every quick one, yet would pass the gate.
    const unlisted = 'r-002';
    expect(meal(household, SHARED).recipeId).not.toBe(unlisted);
    expect(listed).not.toContain(unlisted);
    expect(validWith(inp, household, persons, SHARED, unlisted)).toBe(true);
    const refused = applySwap(inp, household, persons, MEMBER_IDS, SHARED, A, unlisted, {});
    const ineligible = applySwap(inp, household, persons, MEMBER_IDS, SHARED, A, 'r-bfast', {});
    expect(refused).toEqual({ ok: false, error: 'notAnOption' });
    expect(JSON.stringify(refused)).toBe(JSON.stringify(ineligible));
  });

  it("an unlisted dish blocked only by the other member's private cap is NOT_AN_OPTION too", () => {
    const capped = {
      ...defaultEater(B, null),
      sensitivities: [{ id: 'milk' as const, level: 'smallOk' as const }],
      smallOkWeeklyCap: 0,
    };
    const inp = plannerInput({ recipes: [...MORE, recipe('r-milk', { contains: ['milk'] })] }, [
      defaultEater(A, null),
      capped,
    ]);
    const { household, persons } = build(inp);
    expect(household.meals.some((m) => m.recipeId === 'r-milk')).toBe(false);
    expect(swapOptions(inp, household, persons, SHARED, A)).not.toContain('r-milk');
    expect(applySwap(inp, household, persons, MEMBER_IDS, SHARED, A, 'r-milk', {})).toEqual({
      ok: false,
      error: 'notAnOption',
    });
  });
});

describe('swap gate judges what the swap introduces (033d, ADR-042)', () => {
  const milky = (rs: readonly ReturnType<typeof recipe>[]) =>
    rs.map((r) => (r.meals.length > 0 ? { ...r, contains: ['milk' as const] } : r));
  const capped = {
    ...defaultEater(B, null),
    sensitivities: [{ id: 'milk' as const, level: 'smallOk' as const }],
    smallOkWeeklyCap: 0,
  };

  it("B's later private change never moves A's own-meal options or swaps", () => {
    const recipes = milky(MORE);
    const inp = plannerInput({ recipes });
    const { household, persons } = build(inp);
    // B's sensitivity arrives after the week was planned: the stored week now breaks B's cap.
    const later = plannerInput({ recipes }, [defaultEater(A, null), capped]);
    expect(isWeekValid(checkAll(...forCheck(household, persons), later))).toBe(false);
    for (const key of [A_BREAKFAST, A_BOX]) {
      const before = swapOptions(inp, household, persons, key, A);
      expect(before?.length ?? 0).toBeGreaterThan(0);
      expect(JSON.stringify(swapOptions(later, household, persons, key, A))).toBe(
        JSON.stringify(before),
      );
      const id = before?.[0] ?? '';
      expect(JSON.stringify(applySwap(later, household, persons, MEMBER_IDS, key, A, id, {}))).toBe(
        JSON.stringify(applySwap(inp, household, persons, MEMBER_IDS, key, A, id, {})),
      );
    }
  });

  it('on a shared cell, a broken cap only rules out dishes that add to it', () => {
    const inp = plannerInput({
      recipes: [
        ...MORE,
        recipe('r-milk', { contains: ['milk'] }),
        recipe('r-milk2', { contains: ['milk'] }),
      ],
    });
    const { household, persons } = build(inp);
    // Two plain shared cells (no leftovers either way): one becomes a milk dish B's cap later breaks;
    // the other holds no milk dish, so a milk swap there adds to the cap.
    const plain = household.meals.filter(
      (m) =>
        m.kind === 'shared' &&
        m.recipeId !== null &&
        m.leftoverOf === null &&
        !household.meals.some((x) => x.leftoverOf === m.key),
    );
    const [first] = plain;
    const second = plain.find(
      (m) => m !== first && m.recipeId !== 'r-milk' && m.recipeId !== 'r-milk2',
    );
    if (!first || !second) throw new Error('need two plain shared cells');
    const stored: WeekDoc = {
      ...household,
      meals: household.meals.map((m) =>
        m.key === first.key ? { ...m, recipeId: 'r-milk', cooksFor: [m.key] } : m,
      ),
    };
    const later = { ...inp, eaters: [defaultEater(A, null), capped] };
    expect(isWeekValid(checkAll(...forCheck(stored, persons), later))).toBe(false);
    const options = swapOptions(later, stored, persons, second.key, A) ?? [];
    expect(options.length).toBeGreaterThan(0);
    expect(options).not.toContain('r-milk2');
    expect(options).not.toContain('r-milk');
    const [pick] = options;
    const r = applySwap(later, stored, persons, MEMBER_IDS, second.key, A, pick ?? '', {});
    expect(r.ok).toBe(true);
  });
});

describe("swap gate judges the viewer's own violations like any eater's (028b)", () => {
  const MILK = ['r-milk', 'r-milk2', 'r-milk3'] as const;
  const inp = plannerInput({
    recipes: [
      ...MORE,
      ...MILK.map((id) => recipe(id, { contains: ['milk'] })),
      recipe('r-bfast-milk', {
        meals: [],
        tags: ['breakfast'],
        totalMinutes: 5,
        servings: 1,
        contains: ['milk'],
      }),
      recipe('r-cheese', {
        ingredients: [
          { key: 'a', foodId: 'f-rice', grams: 400 },
          { key: 'b', foodId: 'f-cheese', grams: 240 },
          { key: 'c', foodId: 'f-oil', grams: 20 },
        ],
      }),
    ],
  });
  const { household, persons } = build(inp);
  const plain = household.meals.filter(
    (m) =>
      m.kind === 'shared' &&
      m.recipeId !== null &&
      m.leftoverOf === null &&
      !household.meals.some((x) => x.leftoverOf === m.key),
  );
  const [first, second] = plain;
  if (!first || !second) throw new Error('need two plain shared cells');
  // The stored week, planned before A's change: milk in a shared cell and in A's own lunch box.
  const stored: WeekDoc = {
    ...household,
    meals: household.meals.map((m) =>
      m.key === first.key || m.key === A_BOX
        ? { ...m, recipeId: m.key === A_BOX ? 'r-milk' : 'r-milk2', cooksFor: [m.key] }
        : m,
    ),
  };
  const later = (a: Partial<Eater>) => ({
    ...inp,
    eaters: [{ ...defaultEater(A, null), ...a }, defaultEater(B, null)],
  });
  const HARD = [
    { sensitivities: [{ id: 'milk' as const, level: 'allergy' as const }] },
    { sensitivities: [{ id: 'milk' as const, level: 'strict' as const }] },
  ];

  it('a stale own allergy or strict sensitivity no longer blocks swapping each offender out', () => {
    for (const a of HARD) {
      const l = later(a);
      expect(isWeekValid(checkAll(...forCheck(stored, persons), l))).toBe(false);
      for (const key of [first.key, A_BOX]) {
        const options = swapOptions(l, stored, persons, key, A, 100) ?? [];
        expect(options).toContain('r-001');
        // Another offender stays in the week, yet the swap only removes one: allowed.
        expect(applySwap(l, stored, persons, MEMBER_IDS, key, A, 'r-001', {}).ok).toBe(true);
      }
    }
  });

  it('a swap into a dish that hits the viewer is refused, on the same key or as a new violation', () => {
    for (const a of HARD) {
      const l = later(a);
      const cases = [
        { key: A_BOX, id: 'r-milk3' }, // same key, still milk
        { key: first.key, id: 'r-milk3' },
        { key: second.key, id: 'r-milk3' }, // a new violation
        { key: A_BREAKFAST, id: 'r-bfast-milk' }, // a new violation on an own personal meal
      ];
      for (const { key, id } of cases) {
        expect(swapOptions(l, stored, persons, key, A, 100) ?? []).not.toContain(id);
        expect(applySwap(l, stored, persons, MEMBER_IDS, key, A, id, {}).ok).toBe(false);
      }
    }
  });

  it('a swap into a dish with an excluded food is refused despite a stale violation', () => {
    const l = later({ excludedFoodIds: ['f-cheese'], ...HARD[0] });
    for (const key of [A_BOX, second.key]) {
      expect(swapOptions(l, stored, persons, key, A, 100) ?? []).not.toContain('r-cheese');
      expect(applySwap(l, stored, persons, MEMBER_IDS, key, A, 'r-cheese', {}).ok).toBe(false);
    }
  });

  it("property: the viewer's own smallOk overage never grows, and keeping or lowering it is allowed", () => {
    // A's overage on the weekly cap: milk dishes A eats beyond it (the test's own oracle).
    const overage = (doc: WeekDoc, cap: number) =>
      Math.max(
        0,
        doc.meals.filter(
          (m) => m.eaters.includes(A) && (MILK as readonly (string | null)[]).includes(m.recipeId),
        ).length - cap,
      );
    const cells = [...plain.map((m) => m.key), A_BOX];
    const dinners = inp.recipes
      .filter((r) => r.meals.length > 0 && r.tags.includes('packable'))
      .map((r) => r.id);
    fc.assert(
      fc.property(fc.subarray(cells), fc.integer({ min: 0, max: 2 }), fc.nat(), (milky, cap, t) => {
        const target = cells[t % cells.length];
        if (target === undefined) return;
        const doc: WeekDoc = {
          ...household,
          meals: household.meals.map((m) => {
            const i = milky.indexOf(m.key);
            return i < 0 ? m : { ...m, recipeId: MILK[i % MILK.length] ?? 'r-milk' };
          }),
        };
        const l = later({
          sensitivities: [{ id: 'milk' as const, level: 'smallOk' as const }],
          smallOkWeeklyCap: cap,
        });
        const options = swapOptions(l, doc, persons, target, A, 100) ?? [];
        const current = meal(doc, target).recipeId;
        const base = overage(doc, cap);
        for (const id of dinners) {
          if (id === current || id === 'r-cheese') continue;
          const swapped = {
            ...doc,
            meals: doc.meals.map((m) => (m.key === target ? { ...m, recipeId: id } : m)),
          };
          const raised = overage(swapped, cap) > base;
          expect({ id, offered: options.includes(id) }).toEqual({ id, offered: !raised });
          const r = applySwap(l, doc, persons, MEMBER_IDS, target, A, id, {});
          expect({ id, ok: r.ok }).toEqual({ id, ok: !raised });
        }
      }),
      { numRuns: RUNS, seed: 28_002 },
    );
  }, 60_000);
});

describe("swap gate keeps the viewer's own group max on their personal meals (028b review)", () => {
  // Breakfasts with 0, 0.5 and 1 cereal portion: all fit B's breakfast slot (1 cereal portion).
  const bf = (id: string, grams: number) =>
    recipe(id, {
      meals: [],
      tags: ['breakfast'],
      totalMinutes: 5,
      servings: 1,
      ingredients: grams === 0 ? [] : [{ key: 'a', foodId: 'f-rice', grams }],
    });
  const BF = [bf('pb-0', 0), bf('pb-50', 50), bf('pb-100', 100)];
  const inp = plannerInput({ recipes: [...MORE, ...BF] });
  const { household, persons } = build(inp);
  const byId = new Map(inp.recipes.map((r) => [r.id, r]));
  const breakfasts = (persons[B]?.meals ?? []).filter((m) => m.slot === 'breakfast');
  const planFor = (max: number): PlanRulesContent => ({
    ...PLAN,
    slots: [
      ...PLAN.slots,
      { kind: 'breakfast', dayTypes: ['rest'], exchanges: [{ groupId: 'cereais', portions: 1 }] },
    ],
    rules: [
      {
        kind: 'count',
        id: 'r-group',
        subject: { type: 'group', id: 'cereais' },
        per: 'week',
        max,
        text: 'x',
      },
    ],
  });
  const withPlan = (max: number): PlannerInput => ({
    ...inp,
    eaters: [defaultEater(A, null), defaultEater(B, planFor(max))],
  });
  // B's breakfasts only (the plan has no snack slot): `picks[i]` names breakfast i's recipe.
  const stashOf = (picks: readonly (string | null)[]) =>
    ({
      ...persons,
      [B]: {
        ...persons[B],
        meals: breakfasts.map((m, i) => ({
          ...m,
          recipeId: picks[i] ?? null,
          scale: 1,
          items: [],
          gaps: [],
          fit: null,
          why: [],
        })),
      },
    }) as Readonly<Record<string, PersonWeekDoc>>;
  // The test's own oracle: lunches count the plan's 2 cereal portions; breakfasts the recipe's.
  const cereal = (id: string | null) => {
    const r = id === null ? undefined : byId.get(id);
    if (!r) return 0;
    const g = r.ingredients
      .filter((i) => i.foodId === 'f-rice')
      .reduce((n, i) => n + (i.grams ?? 0), 0);
    return g / 100 / r.servings;
  };
  const lunches =
    2 *
    household.meals.filter((m) => m.meal === 'lunch' && m.eaters.includes(B) && m.recipeId !== null)
      .length;
  const overage = (picks: readonly (string | null)[], max: number) =>
    Math.max(0, lunches + picks.reduce((n, id) => n + cereal(id), 0) - max);
  const target = breakfasts[2];
  if (!target) throw new Error('need a third breakfast');

  it('regression: a personal-meal swap that newly breaks the viewer group max is refused', () => {
    const picks = breakfasts.map((_, i) => (i === 2 ? 'pb-0' : null));
    const l = withPlan(lunches); // exactly at the limit
    const stash = stashOf(picks);
    expect(overage(picks, lunches)).toBe(0);
    expect(swapOptions(l, household, stash, target.key, B, 100) ?? []).not.toContain('pb-100');
    expect(applySwap(l, household, stash, MEMBER_IDS, target.key, B, 'pb-100', {})).toEqual({
      ok: false,
      error: 'notAnOption',
    });
  });

  it('regression: a swap that makes an existing overage larger is refused, one that lowers it is allowed', () => {
    const l = withPlan(lunches);
    const half = stashOf(breakfasts.map((_, i) => (i === 2 ? 'pb-50' : null)));
    expect(applySwap(l, household, half, MEMBER_IDS, target.key, B, 'pb-100', {}).ok).toBe(false);
    const full = stashOf(breakfasts.map((_, i) => (i === 2 ? 'pb-100' : null)));
    expect(swapOptions(l, household, full, target.key, B, 100)).toEqual(
      expect.arrayContaining(['pb-0', 'pb-50']),
    );
    expect(applySwap(l, household, full, MEMBER_IDS, target.key, B, 'pb-50', {}).ok).toBe(true);
  });

  it('property: an accepted own personal-meal swap never adds a new or larger group-max overage', () => {
    let accepted = 0;
    let lowered = 0;
    let refusedForGrowth = 0;
    const ids = [null, ...BF.map((r) => r.id)];
    fc.assert(
      fc.property(
        fc.integer({ min: lunches - 2, max: lunches + 4 }),
        fc.array(fc.constantFrom(...ids), {
          minLength: breakfasts.length,
          maxLength: breakfasts.length,
        }),
        fc.nat(),
        (max, picks, t) => {
          const i = t % breakfasts.length;
          const key = breakfasts[i]?.key;
          if (key === undefined) return;
          const l = withPlan(max);
          const stash = stashOf(picks);
          const before = overage(picks, max);
          for (const r of inp.recipes.filter((x) => x.tags.includes('breakfast'))) {
            const res = applySwap(l, household, stash, MEMBER_IDS, key, B, r.id, {});
            const after = overage(
              picks.map((p, j) => (j === i ? r.id : p)),
              max,
            );
            const grew = after > before + 1e-9;
            if (res.ok) {
              accepted += 1;
              if (after < before) lowered += 1;
              expect({ id: r.id, grew }).toEqual({ id: r.id, grew: false });
            } else if (grew) refusedForGrowth += 1;
          }
        },
      ),
      { numRuns: RUNS, seed: 28_004 },
    );
    expect(accepted).toBeGreaterThan(0);
    expect(lowered).toBeGreaterThan(0);
    expect(refusedForGrowth).toBeGreaterThan(0);
  }, 60_000);
});

describe('swap gate judges each member only on meals they eat (028b review)', () => {
  // A: weekly smallOk cap 0 on milk; B: egg allergy. With at most two eaters (PLANNER_BOUNDS), a
  // shared cell is always eaten by both, so the viewer eats every cell they may swap.
  const inp = plannerInput({
    recipes: [
      ...MORE,
      recipe('r-milk', { contains: ['milk'] }),
      recipe('r-milk2', { contains: ['milk'] }),
      recipe('r-egg', { contains: ['eggs'] }),
      recipe('r-fish', { contains: ['fish'] }),
    ],
    eaters: [
      {
        ...defaultEater(A, null),
        sensitivities: [{ id: 'milk', level: 'smallOk' }],
        smallOkWeeklyCap: 0,
      },
      {
        ...defaultEater(B, null),
        // The allergy is filtered by `eligible` before the gate; the `smallOk` cap reaches it.
        sensitivities: [
          { id: 'eggs', level: 'allergy' },
          { id: 'fish', level: 'smallOk' },
        ],
        smallOkWeeklyCap: 0,
      },
    ],
  });
  const { household, persons } = build(inp);
  const stale = cellKey(addDays(START, 4), 'dinner', 'shared', null);
  // A dish A eats already has milk: A is over the cap before any swap.
  const stored: WeekDoc = {
    ...household,
    meals: household.meals.map((m) => ({
      ...m,
      leftoverOf: null,
      cooksFor: [m.key],
      recipeId: m.key === stale ? 'r-milk' : 'r-001',
    })),
  };
  const ids = (key: string) => swapOptions(inp, stored, persons, key, A, 100);
  const swap = (key: string, id: string) =>
    applySwap(inp, stored, persons, MEMBER_IDS, key, A, id, {});

  it('fixture: the cells have the eaters the tests rely on', () => {
    expect(meal(stored, A_BOX).eaters).toEqual([A]);
    expect(meal(stored, SHARED).eaters).toEqual([A, B]);
    expect(meal(stored, B_ALONE).eaters).toEqual([B]);
  });

  it("a cell only the viewer eats: the viewer's own cap applies, the other member's prefs do not", () => {
    expect(ids(A_BOX)).not.toContain('r-milk2');
    expect(swap(A_BOX, 'r-milk2').ok).toBe(false);
    expect(swap(A_BOX, 'r-004').ok).toBe(true);
    // B does not eat A's lunch box, so B's allergy does not narrow it.
    expect(ids(A_BOX)).toContain('r-egg');
    expect(swap(A_BOX, 'r-egg').ok).toBe(true);
  });

  it("a cell only the other member eats is not the viewer's to swap, like an unknown key", () => {
    expect(ids(B_ALONE)).toBeNull();
    expect(swap(B_ALONE, 'r-milk2')).toEqual(swap('nope', 'r-milk2'));
    expect(swap(B_ALONE, 'r-milk2')).toEqual({ ok: false, error: 'notFound' });
  });

  it('a shared cell: the viewer is judged on their own cap, the other eater on their safety, neutrally', () => {
    expect(ids(SHARED)).not.toContain('r-egg');
    expect(ids(SHARED)).not.toContain('r-milk2');
    expect(swap(SHARED, 'r-egg')).toEqual({ ok: false, error: 'notAnOption' });
    expect(swap(SHARED, 'r-milk2')).toEqual({ ok: false, error: 'notAnOption' });
    expect(swap(SHARED, 'r-004').ok).toBe(true);
  });

  it("a shared cell: the other eater's cap is judged by the gate, with the same answer as an unknown id", () => {
    // r-fish passes `eligible` (a `smallOk` dish is no hard hit): with B's cap at 1 it is listed,
    // so at cap 0 it is the gate on the substituted week that refuses it.
    const roomy = {
      ...inp,
      eaters: inp.eaters.map((e) => (e.memberId === B ? { ...e, smallOkWeeklyCap: 1 } : e)),
    };
    expect(swapOptions(roomy, stored, persons, SHARED, A, 100)).toContain('r-fish');
    expect(ids(SHARED)).not.toContain('r-fish');
    expect(swap(SHARED, 'r-fish')).toEqual(swap(SHARED, 'r-unknown'));
    expect(swap(SHARED, 'r-fish')).toEqual({ ok: false, error: 'notAnOption' });
    // B does not eat A's lunch box: B's cap does not narrow it.
    expect(ids(A_BOX)).toContain('r-fish');
    expect(swap(A_BOX, 'r-fish').ok).toBe(true);
  });
});

describe("swap gate compares the other member's totals, not flagged cells (033d, ADR-067)", () => {
  const MILK = ['r-milk', 'r-milk2', 'r-milk3'] as const;
  const inp = plannerInput({
    recipes: [...MORE, ...MILK.map((id) => recipe(id, { contains: ['milk'] }))],
  });
  const { household, persons } = build(inp);
  // Plain shared cells (no leftovers either way), so a swap only changes that one dish.
  const plain = household.meals.filter(
    (m) =>
      m.kind === 'shared' &&
      m.recipeId !== null &&
      m.leftoverOf === null &&
      !household.meals.some((x) => x.leftoverOf === m.key),
  );
  const dinners = inp.recipes.filter((r) => r.meals.length > 0).map((r) => r.id);
  const capped = (cap: number) => ({
    ...inp,
    eaters: [
      defaultEater(A, null),
      {
        ...defaultEater(B, null),
        sensitivities: [{ id: 'milk' as const, level: 'smallOk' as const }],
        smallOkWeeklyCap: cap,
      },
    ],
  });
  const withMilk = (keys: readonly string[]): WeekDoc => ({
    ...household,
    meals: household.meals.map((m) => {
      const i = keys.indexOf(m.key);
      return i < 0 ? m : { ...m, recipeId: MILK[i % MILK.length] ?? 'r-milk', cooksFor: [m.key] };
    }),
  });
  // B's overage on the weekly cap: milk dishes B eats beyond it (the test's own oracle).
  const overage = (doc: WeekDoc, cap: number) =>
    Math.max(
      0,
      doc.meals.filter(
        (m) => m.eaters.includes(B) && (MILK as readonly (string | null)[]).includes(m.recipeId),
      ).length - cap,
    );
  const swapped = (doc: WeekDoc, key: string, id: string): WeekDoc => ({
    ...doc,
    meals: doc.meals.map((m) => (m.key === key ? { ...m, recipeId: id } : m)),
  });

  it('regression: swapping the earlier of two milk dishes off milk lowers the overage and is allowed', () => {
    const [first, second] = plain;
    if (!first || !second) throw new Error('need two plain shared cells');
    const stored = withMilk([first.key, second.key]);
    const later = capped(1);
    // checkWeek flags the second dish; after the swap nothing is over the cap.
    expect(isWeekValid(checkAll(...forCheck(stored, persons), later))).toBe(false);
    for (const key of [first.key, second.key]) {
      const options = swapOptions(later, stored, persons, key, A, 100) ?? [];
      expect(options).toContain('r-001');
      // Milk for milk keeps the overage: not worse, so not refused either.
      expect(options).toContain('r-milk3');
      const r = applySwap(later, stored, persons, MEMBER_IDS, key, A, 'r-001', {});
      expect(r.ok).toBe(true);
    }
  });

  it('property: a swap that keeps or lowers the overage is offered, one that raises it never is', () => {
    expect(plain.length).toBeGreaterThanOrEqual(3);
    expect(dinners.length).toBeLessThan(SWAP_LIMITS.checks);
    fc.assert(
      fc.property(
        fc.subarray(plain.map((m) => m.key)),
        fc.integer({ min: 0, max: 2 }),
        fc.nat(),
        (milky, cap, t) => {
          const target = plain[t % plain.length];
          if (!target) return;
          const stored = withMilk(milky);
          const later = capped(cap);
          const options = swapOptions(later, stored, persons, target.key, A, 100) ?? [];
          const current = meal(stored, target.key).recipeId;
          const base = overage(stored, cap);
          for (const id of dinners) {
            if (id === current) continue;
            const raised = overage(swapped(stored, target.key, id), cap) > base;
            expect({ id, offered: options.includes(id) }).toEqual({ id, offered: !raised });
            const r = applySwap(later, stored, persons, MEMBER_IDS, target.key, A, id, {});
            expect(r.ok).toBe(!raised);
          }
        },
      ),
      { numRuns: RUNS, seed: 33_006 },
    );
  });

  it("twin runs: A's result, undo aside, is the same whatever B's private details, and undo reveals nothing beyond the options list", () => {
    const [first, second, third] = plain;
    if (!first || !second || !third) throw new Error('need three plain shared cells');
    const stored = withMilk([first.key, second.key]);
    // `undo` is masked: it may differ with B's cap exactly as the post-swap options list does
    // (ADR-067), which is asserted separately below. Everything else must be identical.
    const masked = (r: ReturnType<typeof applySwap>) =>
      JSON.stringify(r.ok ? { ...r, undo: null } : r);
    const targets = [first.key, third.key];
    const baseline = Object.fromEntries(
      targets.flatMap((key) =>
        dinners.map((id) => [
          `${key}|${id}`,
          masked(applySwap(inp, stored, persons, MEMBER_IDS, key, A, id, {})),
        ]),
      ),
    );
    const refusals = new Set([
      JSON.stringify({ ok: false, error: 'othersCell' }),
      JSON.stringify({ ok: false, error: 'notAnOption' }),
    ]);
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 3 }),
        fc.constantFrom('smallOk' as const, 'strict' as const),
        fc.subarray(['milk', 'fish', 'gluten'] as const, { minLength: 1 }),
        (cap, level, ids) => {
          const later = {
            ...inp,
            eaters: [
              defaultEater(A, null),
              {
                ...defaultEater(B, null),
                sensitivities: ids.map((id) => ({ id, level })),
                smallOkWeeklyCap: cap,
              },
            ],
          };
          for (const key of targets) {
            const previous = meal(stored, key).recipeId;
            for (const id of dinners) {
              const r = applySwap(later, stored, persons, MEMBER_IDS, key, A, id, {});
              const out = masked(r);
              // Either exactly what A gets with no private data from B at all, or an opaque refusal.
              if (out !== baseline[`${key}|${id}`]) expect(refusals.has(out)).toBe(true);
              // Undo promises only a previous dish the post-swap options list already shows.
              if (r.ok && r.undo) {
                const after = swapOptions(
                  later,
                  r.household,
                  { ...persons, ...r.persons },
                  key,
                  A,
                  100,
                );
                expect(previous !== null && (after ?? []).includes(previous)).toBe(true);
              }
            }
          }
        },
      ),
      { numRuns: RUNS, seed: 33_007 },
    );
    // More of A's swaps now pass the gate, each with an undo check: allow for coverage under load.
  }, 60_000);
});

describe("swap gate: another member's ruleMax totals never grow (033d, ADR-067)", () => {
  // B has a real plan: tag max per day and per week, a group max, a smallOk cap. The oracle below
  // recomputes B's totals from the stored docs alone (never from `checkAll`).
  const TAGS = [[], ['pasta'], ['fried'], ['pasta', 'fried']] as const;
  const dish = TAGS.flatMap((tags, i) => [
    recipe(`d-${String(i)}`, { tags: ['packable', ...tags] }),
    recipe(`dm-${String(i)}`, { tags: ['packable', ...tags], contains: ['milk'] }),
  ]);
  const personal = [
    ...TAGS.map((tags, i) =>
      recipe(`pb-${String(i)}`, {
        meals: [],
        tags: ['breakfast', ...tags],
        totalMinutes: 5,
        ingredients: [],
      }),
    ),
  ];
  const inp = plannerInput({ recipes: [...MORE, ...dish, ...personal] });
  const { household, persons } = build(inp);
  const byId = new Map(inp.recipes.map((r) => [r.id, r]));
  const dinners = inp.recipes.filter((r) => r.meals.length > 0).map((r) => r.id);
  const shared = household.meals.filter((m) => m.kind === 'shared');
  const B_PERSONAL = persons[B]?.meals ?? [];

  interface Limits {
    dayPasta: number;
    weekFried: number;
    weekCereal: number;
    cap: number;
  }
  const planFor = (l: Limits): PlanRulesContent => ({
    ...PLAN,
    slots: [
      ...PLAN.slots,
      {
        kind: 'breakfast',
        dayTypes: ['rest'],
        exchanges: [{ groupId: 'cereais', portions: 1 }],
      },
    ],
    rules: [
      {
        kind: 'count',
        id: 'r-day',
        subject: { type: 'tag', id: 'pasta' },
        per: 'day',
        max: l.dayPasta,
        text: 'x',
      },
      {
        kind: 'count',
        id: 'r-week',
        subject: { type: 'tag', id: 'fried' },
        per: 'week',
        max: l.weekFried,
        text: 'x',
      },
      {
        kind: 'count',
        id: 'r-group',
        subject: { type: 'group', id: 'cereais' },
        per: 'week',
        max: l.weekCereal,
        text: 'x',
      },
    ],
  });
  const withB = (l: Limits) => ({
    ...inp,
    eaters: [
      defaultEater(A, null),
      {
        ...defaultEater(B, planFor(l)),
        sensitivities: [{ id: 'milk' as const, level: 'smallOk' as const }],
        smallOkWeeklyCap: l.cap,
      },
    ],
  });

  // B's overage per limit: total minus max, floored at zero, from the stored docs only.
  const overages = (
    doc: WeekDoc,
    mine: readonly { date: string; recipeId: string | null; items: readonly unknown[] }[],
    l: Limits,
  ) => {
    const total = new Map<string, number>();
    const add = (k: string, n: number) => total.set(k, (total.get(k) ?? 0) + n);
    for (const m of doc.meals) {
      const r = m.recipeId === null ? undefined : byId.get(m.recipeId);
      if (!r || !m.eaters.includes(B)) continue;
      if (r.tags.includes('pasta')) add(`day:${m.date}`, 1);
      if (r.tags.includes('fried')) add('fried', 1);
      if (m.meal === 'lunch') add('cereal', 2);
      if (r.contains.includes('milk')) add('milk', 1);
    }
    let personalCereal = false;
    for (const m of mine) {
      const r = m.recipeId === null ? undefined : byId.get(m.recipeId);
      if (!r) continue;
      if (r.tags.includes('pasta')) add(`day:${m.date}`, 1);
      if (r.tags.includes('fried')) add('fried', 1);
      if (m.items.length > 0) {
        add('cereal', 1);
        personalCereal = true;
      }
    }
    const out = new Map<string, number>();
    for (const [k, n] of total) {
      const max = k.startsWith('day:')
        ? l.dayPasta
        : k === 'fried'
          ? l.weekFried
          : k === 'cereal'
            ? l.weekCereal
            : l.cap;
      // A group `max` is reported only on a personal meal that pushes past it (shared dishes are
      // tallied as the baseline), so it counts as an overage only when one contributes.
      out.set(k, k === 'cereal' && !personalCereal ? 0 : Math.max(0, n - max));
    }
    return out;
  };

  // `viewer` swaps the shared cells: A (another member's totals) or B (the viewer's own, 028b).
  const neverGrows = (viewer: string, seed: number) => {
    let accepted = 0;
    let refusedForGrowth = 0;
    fc.assert(
      fc.property(
        fc.record({
          dayPasta: fc.integer({ min: 0, max: 2 }),
          weekFried: fc.integer({ min: 0, max: 3 }),
          weekCereal: fc.integer({ min: 0, max: 12 }),
          cap: fc.integer({ min: 0, max: 3 }),
        }),
        // Per shared cell: a dish index, or -1 for an emptied cell.
        fc.array(fc.integer({ min: -1, max: dish.length - 1 }), {
          minLength: shared.length,
          maxLength: shared.length,
        }),
        fc.array(fc.integer({ min: -1, max: TAGS.length - 1 }), {
          minLength: B_PERSONAL.length,
          maxLength: B_PERSONAL.length,
        }),
        fc.nat(),
        (limits, picks, mine, t) => {
          const target = shared[t % shared.length];
          if (!target) return;
          const meals = household.meals.map((m) => {
            const i = shared.findIndex((x) => x.key === m.key);
            const pick = i < 0 ? undefined : picks[i];
            return {
              ...m,
              leftoverOf: null,
              cooksFor: [m.key],
              recipeId:
                pick === undefined ? m.recipeId : pick < 0 ? null : (dish[pick]?.id ?? null),
            };
          });
          const stored: WeekDoc = { ...household, meals };
          const bMeals = B_PERSONAL.map((m, i) => {
            const pick = m.slot === 'breakfast' ? (mine[i] ?? -1) : -1;
            return {
              ...m,
              recipeId: pick < 0 ? null : `pb-${String(pick)}`,
              scale: 1,
              gaps: [],
              items:
                pick < 0
                  ? []
                  : [
                      {
                        groupId: 'cereais',
                        equivalent: 0,
                        foodId: 'f-rice',
                        portions: 1,
                        grams: 100,
                      },
                    ],
            };
          });
          const stash = { ...persons, [B]: { ...persons[B], meals: bMeals } } as Readonly<
            Record<string, PersonWeekDoc>
          >;
          const later = withB(limits);
          const before = overages(stored, bMeals, limits);
          for (const id of dinners) {
            const r = applySwap(later, stored, stash, MEMBER_IDS, target.key, viewer, id, {});
            const after = overages(
              {
                ...stored,
                meals: stored.meals.map((m) => (m.key === target.key ? { ...m, recipeId: id } : m)),
              },
              bMeals,
              limits,
            );
            const grew = [...after].some(([k, n]) => n > (before.get(k) ?? 0));
            if (r.ok) {
              accepted += 1;
              expect({ id, grew }).toEqual({ id, grew: false });
            } else if (grew) refusedForGrowth += 1;
          }
        },
      ),
      { numRuns: RUNS, seed },
    );
    expect(accepted).toBeGreaterThan(0);
    expect(refusedForGrowth).toBeGreaterThan(0);
  };

  // Stale own violations no longer block, so more swaps pass and each run applies more of them:
  // allow for coverage on a shared machine.
  it("property: an accepted swap never raises any of B's over-limit totals (fail closed)", () => {
    neverGrows(A, 33_008);
  }, 60_000);

  it("property: the viewer's own over-limit totals never grow either, stale ones aside (028b)", () => {
    neverGrows(B, 28_003);
  }, 60_000);
});

describe('swapGate (033d)', () => {
  const empty: WeekCheck = { shared: [], personal: {} };
  it("answers a neutral othersCell when only another member's violations block", () => {
    expect(swapGate(empty, A)).toBe('ok');
    expect(swapGate({ shared: [], personal: { [B]: [{ code: 'smallOkCap', key: 'k' }] } }, A)).toBe(
      'othersCell',
    );
    expect(swapGate({ shared: [], personal: { [A]: [{ code: 'excess', key: 'k' }] } }, A)).toBe(
      'invalid',
    );
    expect(swapGate({ shared: [{ code: 'tooLong', key: 'k' }], personal: {} }, A)).toBe('invalid');
  });
});

describe('swapOptions properties (033d)', () => {
  it('every option passes checkAll, never is the current recipe, and is deterministic', () => {
    fc.assert(
      fc.property(weekCaseArb, fc.nat(), fc.nat(), (c, i, v) => {
        const target = c.household.meals[i % Math.max(1, c.household.meals.length)];
        if (!target) return;
        const viewer = c.memberIds[v % c.memberIds.length] ?? '';
        const options = swapOptions(c.inp, c.household, c.persons, target.key, viewer);
        const allowed = target.kind === 'shared' || target.eaters[0] === viewer;
        if (!allowed) {
          expect(options).toBeNull();
          return;
        }
        expect(options).not.toBeNull();
        expect(options?.length ?? 0).toBeLessThanOrEqual(SWAP_LIMITS.options);
        expect(options).not.toContain(target.recipeId);
        for (const id of options ?? [])
          expect(validWith(c.inp, c.household, c.persons, target.key, id)).toBe(true);
        expect(swapOptions(c.inp, c.household, c.persons, target.key, viewer)).toEqual(options);
      }),
      { numRuns: RUNS, seed: 33_004 },
    );
  });
});

describe('applySwap undo (033d, DR-30)', () => {
  it('undo is only offered when re-picking the previous recipe is accepted and restores it', () => {
    let offered = 0;
    fc.assert(
      fc.property(weekCaseArb, fc.nat(), fc.nat(), (c, i, v) => {
        const target = c.household.meals[i % Math.max(1, c.household.meals.length)];
        const viewer = c.memberIds[v % c.memberIds.length] ?? '';
        if (!target || !(target.kind === 'shared' || target.eaters[0] === viewer)) return;
        const [pick] = swapOptions(c.inp, c.household, c.persons, target.key, viewer) ?? [];
        if (pick === undefined) return;
        const r = applySwap(
          c.inp,
          c.household,
          c.persons,
          c.memberIds,
          target.key,
          viewer,
          pick,
          {},
        );
        if (!r.ok) return;
        if (target.leftoverOf !== null || target.recipeId === null) expect(r.undo).toBe(false);
        if (!r.undo || target.recipeId === null) return;
        offered += 1;
        const persons = { ...c.persons, ...r.persons };
        const back = applySwap(
          c.inp,
          r.household,
          persons,
          c.memberIds,
          target.key,
          viewer,
          target.recipeId,
          {},
        );
        expect(back.ok).toBe(true);
        if (back.ok) expect(meal(back.household, target.key).recipeId).toBe(target.recipeId);
      }),
      { numRuns: RUNS, seed: 33_008 },
    );
    expect(offered).toBeGreaterThan(0);
  });
});

describe('swapOptions privacy (033d AC6)', () => {
  it("A's options never depend on the dish of B's single-eater cells", () => {
    // More dishes than cells, so some are unused this week and the ranking can tell them apart.
    const extra = Array.from({ length: 16 }, (_, i) =>
      recipe(`r-x${String(i).padStart(2, '0')}`, { totalMinutes: 10 + i }),
    );
    const { inp, household, persons } = build(plannerInput({ recipes: [...MORE, ...extra] }));
    const bCells = household.meals.filter((m) => m.kind !== 'shared' && m.eaters[0] === B);
    expect(bCells.length).toBeGreaterThan(0);
    const aKeys = household.meals
      .filter((m) => m.kind === 'shared' || m.eaters[0] === A)
      .map((m) => m.key);
    const ids = inp.recipes.filter((r) => r.meals.length > 0).map((r) => r.id);
    const before = aKeys.map((k) => swapOptions(inp, household, persons, k, A));
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...ids), { minLength: bCells.length, maxLength: bCells.length }),
        (picks) => {
          const changed: WeekDoc = {
            ...household,
            meals: household.meals.map((m) => {
              const i = bCells.findIndex((c) => c.key === m.key);
              return i < 0
                ? m
                : { ...m, recipeId: picks[i] ?? m.recipeId, leftoverOf: null, cooksFor: [m.key] };
            }),
          };
          fc.pre(isWeekValid(checkAll(...forCheck(changed, persons), inp)));
          expect(aKeys.map((k) => swapOptions(inp, changed, persons, k, A))).toEqual(before);
        },
      ),
      { numRuns: RUNS, seed: 33_005 },
    );
  });
});

describe('planFitsOf (033d own badges)', () => {
  const NO_PREFS = { sensitivities: [], excludedFoodIds: [] };
  it("gives the viewer's own plan fit per own cell and personal meal, nothing without a plan", () => {
    const inp = plannerInput({ recipes: MORE }, [defaultEater(A, PLAN), defaultEater(B, null)]);
    const { household, persons } = build(inp);
    const fits = planFitsOf(
      A,
      household,
      persons[A] ?? null,
      PLAN,
      inp.recipes,
      inp.categoryOfFood,
      inp.containsOfFood,
      NO_PREFS,
    );
    const ownKeys = new Set([
      ...household.meals.filter((m) => m.eaters.includes(A)).map((m) => m.key),
      ...(persons[A]?.meals.map((m) => m.key) ?? []),
    ]);
    expect(Object.keys(fits).length).toBeGreaterThan(0);
    for (const [k, v] of Object.entries(fits)) {
      expect(ownKeys.has(k)).toBe(true);
      expect(PLAN_FITS).toContain(v);
    }
    // The synthetic recipes are an exact lunch for PLAN.
    expect(fits[cellKey(addDays(START, 2), 'lunch', 'shared', null)]).toBe('within');
    expect(
      planFitsOf(
        B,
        household,
        persons[B] ?? null,
        null,
        inp.recipes,
        {},
        inp.containsOfFood,
        NO_PREFS,
      ),
    ).toEqual({});
    expect(planFitsOf(A, household, null, PLAN, inp.recipes, {}, {}, NO_PREFS)).toEqual({});
  });

  it("028b: the viewer's own prefs drop a plan equivalent they avoid, so the meal reads outside", () => {
    // No oil in any recipe: the fat portion comes from a plan component (`f-oil`).
    const lean = MORE.map((r) => ({
      ...r,
      ingredients: r.ingredients.filter((i) => i.foodId !== 'f-oil'),
    }));
    const inp = plannerInput({ recipes: lean }, [defaultEater(A, PLAN), defaultEater(B, null)]);
    const { household, persons } = build(inp);
    const lunch = cellKey(addDays(START, 2), 'lunch', 'shared', null);
    const fitsWith = (person: {
      sensitivities: Eater['sensitivities'];
      excludedFoodIds: string[];
    }) =>
      planFitsOf(
        A,
        household,
        persons[A] ?? null,
        PLAN,
        inp.recipes,
        inp.categoryOfFood,
        inp.containsOfFood,
        person,
      );
    expect(fitsWith(NO_PREFS)[lunch]).toBe('within');
    // `f-oil` is the only equivalent of PLAN's fat group: excluding it leaves the lunch below plan.
    expect(fitsWith({ sensitivities: [], excludedFoodIds: ['f-oil'] })[lunch]).toBe('outside');
    // An excluded food outside the plan's groups changes nothing.
    expect(fitsWith({ sensitivities: [], excludedFoodIds: ['f-other'] })[lunch]).toBe('within');
  });
});

describe('introduced (033d, 028b): who is judged on a swap', () => {
  const KEY = 'k-swapped';
  const OTHER = 'k-other';
  const cell = (eaters: string[], kind: PlannedMeal['kind']): PlannedMeal => ({
    key: KEY,
    date: START,
    meal: 'dinner',
    kind,
    eaters,
    cook: eaters[0] ?? null,
    minutes: 30,
    recipeId: 'r-001',
    leftoverOf: null,
    cooksFor: [KEY],
    why: [],
  });
  const personalMeal: PersonalMeal = {
    key: KEY,
    date: START,
    slot: 'breakfast',
    recipeId: 'r-bfast',
    scale: 1,
    items: [],
    gaps: [],
    fit: null,
    why: [],
  };
  const run = (
    target: Parameters<typeof introduced>[2],
    before: WeekCheck,
    after: WeekCheck,
    ownGrew = false,
  ) =>
    introduced(
      before,
      after,
      target,
      A,
      [],
      { meals: target.kind === 'cell' ? [target.meal] : [], persons: {} },
      undefined,
      recipe('r-new'),
      ownGrew,
    );
  const stale = { code: 'sensitivity' as const, key: OTHER };
  const fresh = { code: 'excluded' as const, key: OTHER };

  it('a non-eater (own single-eater cell): a stored violation of theirs is ignored, only a new one counts', () => {
    const target = { kind: 'cell' as const, meal: cell([A], 'lunchbox') };
    const before: WeekCheck = { shared: [], personal: { [B]: [stale] } };
    expect(run(target, before, { shared: [], personal: { [B]: [stale] } }).personal).toEqual({});
    expect(run(target, before, { shared: [], personal: { [B]: [stale, fresh] } }).personal).toEqual(
      { [B]: [stale, fresh] },
    );
  });

  it('a non-eater (own personal meal): eats() is the viewer alone', () => {
    const target = { kind: 'personal' as const, meal: personalMeal };
    const before: WeekCheck = { shared: [], personal: { [A]: [stale], [B]: [stale] } };
    const after: WeekCheck = { shared: [], personal: { [A]: [stale], [B]: [stale] } };
    // Neither grew: the viewer's stored violation is not worse, B is not touched.
    expect(run(target, before, after).personal).toEqual({});
    // The viewer eats it: a grown overage blocks with all of their violations; B still not.
    expect(run(target, before, after, true).personal).toEqual({ [A]: [stale] });
  });

  it('an eater of a shared cell: a violation on the swapped key counts even if stored before', () => {
    const target = { kind: 'cell' as const, meal: cell([A, B], 'shared') };
    const onKey = { code: 'sensitivity' as const, key: KEY };
    const before: WeekCheck = { shared: [], personal: { [B]: [onKey] } };
    expect(run(target, before, { shared: [], personal: { [B]: [onKey] } }).personal).toEqual({
      [B]: [onKey],
    });
    // A stored violation elsewhere is not made worse by this swap.
    expect(
      run(
        target,
        { shared: [], personal: { [B]: [stale] } },
        { shared: [], personal: { [B]: [stale] } },
      ).personal,
    ).toEqual({});
  });
});
