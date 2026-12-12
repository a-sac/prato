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
import { cellKey } from '../planner/cells';
import { checkAll, isWeekValid } from '../planner';
import { personalKey } from '../planner/personal';
import type { PlannerInput, WeekCheck } from '../planner/types';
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
  const meals = doc.meals.map((m) =>
    m.key === key ? { ...m, recipeId: id, leftoverOf: null } : m,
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
    // Two plain shared cells (no leftovers either way): one becomes a milk dish B's cap later breaks.
    const plain = household.meals.filter(
      (m) =>
        m.kind === 'shared' &&
        m.recipeId !== null &&
        m.leftoverOf === null &&
        !household.meals.some((x) => x.leftoverOf === m.key),
    );
    const [first, second] = plain;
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
      planFitsOf(B, household, persons[B] ?? null, null, inp.recipes, {}, inp.containsOfFood),
    ).toEqual({});
    expect(planFitsOf(A, household, null, PLAN, inp.recipes, {}, {})).toEqual({});
  });
});
