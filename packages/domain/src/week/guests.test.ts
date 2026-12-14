import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  A,
  B,
  draftOf,
  MEMBER_IDS,
  plannerInput,
  servingsOf,
  START,
} from '../../test/arbitraries/week';
import { addDays } from '../dates';
import { DEFAULT_SHARING } from '../household/visibility';
import { cookQuantities, type CookRecipe } from '../servings/cook';
import {
  GUEST_BOUNDS,
  guestParts,
  guestTotal,
  parseGuests,
  type GuestsInput,
  type MealGuests,
} from '../servings/guests';
import type { PlannedMeal } from '../planner/types';
import { PREF_SCALES } from '../servings/bounds';
import { checkAll } from '../planner';
import { weekDemand } from '../grocery/demand';
import type { RecipeContent } from '../recipes/types';
import {
  carryGuests,
  guestCell,
  homeCellKey,
  loadWeekDoc,
  partsAt,
  setGuests,
  forCheck,
  splitDraft,
  swapOptions,
  weekViewFor,
  type WeekDoc,
} from '.';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const inp = plannerInput();
const draft = draftOf(inp);
const { household, persons } = splitDraft(draft, inp.days, servingsOf(draft, inp));
const shared = household.meals.find((m) => m.kind === 'shared' && m.recipeId !== null);
const individual = household.meals.find((m) => m.kind === 'individual');
const lunchbox = household.meals.find((m) => m.kind === 'lunchbox');
if (!shared || !individual || !lunchbox) throw new Error('fixture lacks a cell kind');
const G: GuestsInput = { adults: 2, children: 1, scale: 1, label: 'Jantar' };
const MEMBERS = [
  { id: A, displayName: 'Pessoa A', sharing: DEFAULT_SHARING },
  { id: B, displayName: 'Pessoa B', sharing: DEFAULT_SHARING },
];

describe('parseGuests (AC2)', () => {
  it('accepts exactly the closed shape and trims the label', () => {
    expect(parseGuests({ ...G, label: '  Jantar  ' })).toEqual({ ok: true, value: G });
    expect(parseGuests({ ...G, label: '   ' })).toEqual({
      ok: true,
      value: { ...G, label: null },
    });
  });
  it('sum 0 means remove', () => {
    expect(parseGuests({ adults: 0, children: 0, scale: 1, label: null })).toEqual({
      ok: true,
      value: null,
    });
  });
  it.each([
    [{ ...G, memberId: 'x' }, 'badShape'],
    [{ ...G, name: 'x' }, 'badShape'],
    [{ adults: 1, children: 0, scale: 1 }, 'badShape'],
    [{ ...G, adults: 1.5 }, 'badShape'],
    [{ ...G, adults: '1' }, 'badShape'],
    [{ ...G, scale: 1.1 }, 'badStep'],
    [{ ...G, scale: 3 }, 'badStep'],
    [{ ...G, adults: 8, children: 3 }, 'outOfBounds'],
    [{ ...G, adults: -1 }, 'outOfBounds'],
    [{ ...G, adults: 11, children: 0 }, 'outOfBounds'],
    [{ ...G, label: 'a\nb' }, 'badText'],
    [{ ...G, label: 'x'.repeat(41) }, 'badText'],
    [{ ...G, label: 5 }, 'badText'],
    [null, 'badShape'],
    [[], 'badShape'],
  ])('rejects %j with %s', (input, code) => {
    const r = parseGuests(input);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe('INVALID_GUESTS');
      expect(r.issues?.[0]?.code).toBe(code);
    }
  });
  it('is total and accepts exactly the grid (G7)', () => {
    fc.assert(
      fc.property(fc.anything(), (x) => {
        expect(() => parseGuests(x)).not.toThrow();
      }),
      { numRuns: 200 },
    );
    fc.assert(
      fc.property(
        fc.integer({ min: -2, max: 12 }),
        fc.integer({ min: -2, max: 12 }),
        fc.double({ min: 0, max: 4, noNaN: true }),
        (adults, children, scale) => {
          const r = parseGuests({ adults, children, scale, label: null });
          const ok =
            adults >= 0 &&
            children >= 0 &&
            adults <= 10 &&
            children <= 10 &&
            adults + children <= 10 &&
            PREF_SCALES.includes(scale);
          expect(r.ok).toBe(ok);
          if (r.ok && r.value) expect(parseGuests({ ...r.value })).toEqual(r);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('guestParts / guestTotal (AC3)', () => {
  it('adults at scale, then children at half a dose, without components', () => {
    expect(guestParts({ adults: 2, children: 1, scale: 1.5 })).toEqual([
      { scale: 1.5, components: [] },
      { scale: 1.5, components: [] },
      { scale: 0.5, components: [] },
    ]);
    expect(guestTotal({ adults: 2, children: 1, scale: 1.5 })).toBe(3.5);
    expect(GUEST_BOUNDS.childScale).toBe(0.5);
  });
});

describe('guestCell (AC6)', () => {
  const asB = (k: string) => guestCell(household.meals, k, B);
  it('shared cell for anyone, individual cell only for its owner, never a lunch box', () => {
    expect(asB(shared.key)).toEqual(shared);
    expect(guestCell(household.meals, shared.key, A)).toEqual(shared);
    expect(guestCell(household.meals, individual.key, individual.eaters[0] ?? '')).toEqual(
      individual,
    );
    const other = individual.eaters[0] === A ? B : A;
    expect(guestCell(household.meals, individual.key, other)).toBeNull();
    expect(guestCell(household.meals, lunchbox.key, lunchbox.eaters[0] ?? '')).toBeNull();
    expect(asB('nope')).toBeNull();
  });
  it('two individual cells at one meal: only the home (first) one takes guests', () => {
    const second: PlannedMeal = {
      ...individual,
      key: 'second-individual',
      eaters: [individual.eaters[0] === A ? B : A],
    };
    const meals = [individual, second];
    const [o1, o2] = [individual.eaters[0] ?? '', second.eaters[0] ?? ''];
    expect(homeCellKey(meals, individual.date, individual.meal)).toBe(individual.key);
    expect(guestCell(meals, individual.key, o1)).toEqual(individual);
    expect(guestCell(meals, second.key, o2)).toBeNull();
    expect(guestCell(meals, second.key, o1)).toBeNull();
  });
});

describe('setGuests / load / carry (AC5, AC6)', () => {
  it('sets, sorts, replaces and removes without touching other fields', () => {
    const approved: WeekDoc = { ...household, approvedBy: [A], approvedAt: null };
    const later = household.meals.find((m) => m.kind === 'shared' && m.date > shared.date);
    if (!later) throw new Error('fixture');
    const d1 = setGuests(approved, later, G);
    const d2 = setGuests(d1, shared, { ...G, adults: 1 });
    expect(d2.guests?.map((g) => `${g.date}:${g.meal}`)).toEqual(
      [shared, later].sort((a, b) => (a.date < b.date ? -1 : 1)).map((m) => `${m.date}:${m.meal}`),
    );
    expect(d2.approvedBy).toEqual([A]);
    expect({ ...d2, guests: undefined }).toEqual({ ...approved, guests: undefined });
    const d3 = setGuests(setGuests(d2, shared, null), later, null);
    expect('guests' in d3).toBe(false);
    expect(d3).toEqual(approved);
    expect(setGuests(d2, shared, { ...G, adults: 3 }).guests).toHaveLength(2);
  });

  it('G10: load accepts what setGuests writes and the absent key', () => {
    expect(loadWeekDoc(clone(household), MEMBER_IDS).ok).toBe(true);
    const d = setGuests(household, shared, G);
    expect(loadWeekDoc(clone(d), MEMBER_IDS)).toEqual({ ok: true, value: d });
  });

  const entry: MealGuests = { date: shared.date, meal: shared.meal, ...G };
  const codeOf = (guests: unknown) => {
    const r = loadWeekDoc(clone({ ...household, guests }), MEMBER_IDS);
    return r.ok ? 'ok' : r.issues?.map((i) => i.code)[0];
  };
  it('G10: each malformation gives its code', () => {
    expect(codeOf([{ ...entry, memberId: 'x' }])).toBe('badShape');
    expect(codeOf([entry, entry])).toBe('duplicateKey');
    expect(codeOf([{ ...entry, date: addDays(START, 9) }])).toBe('badDate');
    expect(codeOf(Array.from({ length: 15 }, () => entry))).toBe('tooMany');
    expect(codeOf([{ ...entry, adults: 8, children: 3 }])).toBe('outOfBounds');
    expect(codeOf([{ ...entry, adults: 0, children: 0 }])).toBe('outOfBounds');
    expect(codeOf([{ ...entry, label: ' x ' }])).toBe('badShape');
    expect(codeOf('x')).toBe('badShape');
  });
  it('an entry with no home cell is an orphan (badKey) and an off-grid scale is outOfBounds', () => {
    const d: WeekDoc = {
      ...clone(household),
      meals: household.meals.filter(
        (m) => m.kind === 'lunchbox' || m.date !== lunchbox.date || m.meal !== lunchbox.meal,
      ),
    };
    expect(d.meals.some((m) => m.date === lunchbox.date && m.meal === lunchbox.meal)).toBe(true);
    expect(
      d.meals.filter(
        (m) => m.date === lunchbox.date && m.meal === lunchbox.meal && m.kind !== 'lunchbox',
      ),
    ).toEqual([]);
    const r = loadWeekDoc(
      clone({ ...d, guests: [{ ...entry, date: lunchbox.date, meal: lunchbox.meal }] }),
      MEMBER_IDS,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues?.map((i) => i.code)).toContain('badKey');
    expect(codeOf([{ ...entry, scale: 1.1 }])).toBe('outOfBounds');
  });

  it('an entry with empty meals is an orphan (badKey)', () => {
    const r = loadWeekDoc(
      clone({ ...household, meals: [], servings: [], guests: [entry] }),
      MEMBER_IDS,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues?.map((i) => i.code)).toContain('badKey');
  });

  it('G8: carry keeps a subset from today on, idempotently, and every kept entry loads', () => {
    const homes = household.meals.filter((m) => m.kind === 'shared');
    expect(carryGuests(undefined, household.meals, START)).toEqual([]);
    fc.assert(
      fc.property(
        fc.subarray([...homes]),
        fc.integer({ min: 0, max: 7 }),
        fc.subarray([...household.meals]),
        (picked, offset, remaining) => {
          const today = addDays(START, offset);
          const d = picked.reduce((doc, c) => setGuests(doc, c, G), household);
          const kept = carryGuests(d.guests, remaining, today);
          for (const g of kept) {
            expect(d.guests).toContainEqual(g);
            expect(g.date >= today).toBe(true);
            expect(homeCellKey(remaining, g.date, g.meal)).not.toBeNull();
          }
          // Nothing is dropped for another reason.
          const expected = (d.guests ?? []).filter(
            (g) => g.date >= today && homeCellKey(remaining, g.date, g.meal) !== null,
          );
          expect(kept).toEqual(expected);
          expect(carryGuests(kept, remaining, today)).toEqual(kept);
          expect(loadWeekDoc(clone({ ...household, guests: kept }), MEMBER_IDS).ok).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('partsAt (AC3, G9)', () => {
  it('members then guests on the home cell only; fallback one dose per eater', () => {
    const d = setGuests(household, shared, G);
    const own = d.servings.filter((s) => s.mealKey === shared.key);
    const parts = partsAt(d, shared.key);
    expect(parts).toHaveLength(own.length + 3);
    expect(parts.slice(0, own.length)).toEqual(
      own.map((s) => ({ scale: s.scale, components: s.components })),
    );
    expect(partsAt(household, shared.key)).toHaveLength(own.length);
    expect(partsAt({ ...d, servings: [] }, shared.key)).toHaveLength(shared.eaters.length + 3);
    expect(partsAt(d, lunchbox.key).length).toBe(
      d.servings.filter((s) => s.mealKey === lunchbox.key).length,
    );
    expect(partsAt(d, 'nope')).toEqual([]);
  });
  it('G9: cook servings follow members plus adults and children', () => {
    const recipe = {
      servings: 4,
      ingredients: [{ key: 'i', name: 'Rice', qty: 400, unit: 'g', foodId: 'f-a' }],
    } as unknown as CookRecipe;
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        fc.constantFrom(...PREF_SCALES),
        (adults, children, scale) => {
          fc.pre(adults + children >= 1 && adults + children <= 10);
          const d = setGuests(household, shared, { adults, children, scale, label: null });
          const members = d.servings
            .filter((s) => s.mealKey === shared.key)
            .reduce((n, s) => n + s.scale, 0);
          const q = cookQuantities(recipe, partsAt(d, shared.key));
          expect(q.servings).toBeCloseTo(members + adults * scale + children * 0.5, 9);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('weekDemand with guests (AC4)', () => {
  const rice = {
    v: 1,
    name: 'Rice',
    servings: 4,
    ingredients: [{ key: 'i', name: 'Rice', qty: 400, unit: 'g', foodId: 'f-a' }],
  } as unknown as RecipeContent;
  const cell: PlannedMeal = { ...shared, recipeId: 'r-x', eaters: [A, B], leftoverOf: null };
  const mk = (guests: MealGuests[], from = shared.date, meals = [cell]) =>
    weekDemand({
      from,
      meals,
      servings: [
        { mealKey: cell.key, memberId: A, scale: 1, components: [] },
        { mealKey: cell.key, memberId: B, scale: 1, components: [] },
      ],
      personalMeals: [],
      recipes: new Map([['r-x', rice]]),
      guests,
    });
  const g: MealGuests = {
    date: cell.date,
    meal: cell.meal,
    adults: 2,
    children: 1,
    scale: 1,
    label: 'SECRET',
  };
  it('adds 400 * 2.5 / 4 = 250 g to 200 g', () => {
    expect(mk([]).demand[0]?.qty).toBeCloseTo(200);
    const out = mk([g]);
    expect(out.demand[0]?.qty).toBeCloseTo(450);
    expect(JSON.stringify(out)).not.toContain('SECRET');
    expect(Object.keys(out.demand[0] ?? {})).not.toContain('date');
  });
  it('G4: skipped on unfilled cells and roots before from', () => {
    expect(mk([g], addDays(cell.date, 1)).demand).toEqual([]);
    const unfilled: PlannedMeal = {
      ...cell,
      recipeId: null,
      unfilled: 'noEligibleRecipe' as const,
    };
    expect(mk([g], cell.date, [unfilled]).demand).toEqual([]);
  });
  it('leftover cell with guests counts at the root date (AC11)', () => {
    const root: PlannedMeal = { ...cell, key: 'root', eaters: [A, B] };
    const left: PlannedMeal = {
      ...cell,
      key: 'left',
      date: addDays(cell.date, 1),
      recipeId: null,
      leftoverOf: 'root',
      eaters: [A, B],
    };
    const gl: MealGuests = { ...g, date: left.date, meal: left.meal, label: null };
    const run = (from: typeof cell.date) =>
      weekDemand({
        from,
        meals: [root, left],
        servings: [],
        personalMeals: [],
        recipes: new Map([['r-x', rice]]),
        guests: [gl],
      });
    const base = weekDemand({
      from: cell.date,
      meals: [root, left],
      servings: [],
      personalMeals: [],
      recipes: new Map([['r-x', rice]]),
      guests: [],
    });
    const sum = (d: { demand: readonly { qty: number | null }[] }) =>
      d.demand.reduce((n, x) => n + (x.qty ?? 0), 0);
    expect(sum(run(cell.date))).toBeCloseTo(sum(base) + (400 * guestTotal(gl)) / 4);
    expect(run(addDays(cell.date, 1)).demand).toEqual([]);
  });
  it('individual home cell with guests grows qty and has no use key', () => {
    const solo: PlannedMeal = { ...cell, key: 'solo', kind: 'individual', eaters: [A] };
    const run = (guests: MealGuests[]) =>
      weekDemand({
        from: solo.date,
        meals: [solo],
        servings: [],
        personalMeals: [],
        recipes: new Map([['r-x', rice]]),
        guests,
      });
    const out = run([g]);
    expect(out.demand[0]?.qty).toBeGreaterThan(run([]).demand[0]?.qty ?? 0);
    expect(Object.keys(out.demand[0] ?? {})).not.toContain('use');
  });
  it('shared and individual at the same slot: only the shared cell grows', () => {
    const solo: PlannedMeal = { ...cell, key: 'solo', kind: 'individual', eaters: [A] };
    const run = (guests: MealGuests[]) =>
      weekDemand({
        from: cell.date,
        meals: [cell, solo],
        servings: [],
        personalMeals: [],
        recipes: new Map([['r-x', rice]]),
        guests,
      });
    const base = run([]).demand;
    const out = run([g]).demand;
    expect(out[0]?.qty).toBeGreaterThan(base[0]?.qty ?? 0);
    expect(out[1]?.qty).toBeCloseTo(base[1]?.qty ?? 0);
  });
  it('lands on the home cell only: a lunch box adds nothing', () => {
    const box = { ...cell, key: 'box', kind: 'lunchbox' as const };
    const out = weekDemand({
      from: cell.date,
      meals: [box],
      servings: [],
      personalMeals: [],
      recipes: new Map([['r-x', rice]]),
      guests: [g],
    });
    expect(out.demand[0]?.qty).toBeCloseTo((400 * 2) / 4);
  });
});

describe('weekViewFor (AC7)', () => {
  it('lists guests for every member, [] when none', () => {
    const d = setGuests(household, shared, G);
    for (const id of MEMBER_IDS) {
      const v = weekViewFor(id, d, persons[id] ?? null, MEMBERS);
      expect(v.guests).toEqual(d.guests);
    }
    expect(weekViewFor(A, household, persons[A] ?? null, MEMBERS).guests).toEqual([]);
  });
  it('G6: guests change nothing of any viewer, check or swap except the guests list', () => {
    const cells = household.meals.filter((m) => m.kind !== 'lunchbox');
    const approved: WeekDoc = { ...household, approvedBy: [A], approvedAt: null };
    const swaps = (doc: WeekDoc, viewer: string) =>
      swapOptions(inp, doc, persons, shared.key, viewer);
    const before = {
      check: checkAll(...forCheck(approved, persons), inp),
      swapA: swaps(approved, A),
      swapB: swaps(approved, B),
    };
    fc.assert(
      fc.property(
        fc.constantFrom(...cells),
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        fc.constantFrom(...PREF_SCALES),
        (cell, adults, children, scale) => {
          fc.pre(adults + children >= 1 && adults + children <= 10);
          const d = setGuests(approved, cell, { adults, children, scale, label: 'x' });
          expect(d.guests).toHaveLength(1);
          expect(d.servings).toEqual(approved.servings);
          expect(d.meals).toEqual(approved.meals);
          expect(d.approvedBy).toEqual(approved.approvedBy);
          expect(d.approvedAt).toEqual(approved.approvedAt);
          expect(checkAll(...forCheck(d, persons), inp)).toEqual(before.check);
          expect(swaps(d, A)).toEqual(before.swapA);
          expect(swaps(d, B)).toEqual(before.swapB);
          for (const id of MEMBER_IDS) {
            const a = weekViewFor(id, approved, persons[id] ?? null, MEMBERS);
            const b = weekViewFor(id, d, persons[id] ?? null, MEMBERS);
            expect({ ...b, guests: [] }).toEqual(a);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('homeCellKey', () => {
  it('prefers the shared cell, else the first individual, never a lunch box', () => {
    expect(homeCellKey(household.meals, shared.date, shared.meal)).toBe(shared.key);
    expect(homeCellKey(household.meals, individual.date, individual.meal)).toBe(
      household.meals.find(
        (m) => m.date === individual.date && m.meal === individual.meal && m.kind === 'individual',
      )?.key,
    );
    expect(homeCellKey([], START, 'lunch')).toBeNull();
  });
});
