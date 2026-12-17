// 032e: leftovers across weeks (meals ahead, carry-in, loader, drift, swap, projection, demand).
import { describe, expect, it } from 'vitest';
import { days, eater, recipe } from '../../test/arbitraries/planner';
import { A, B, MEMBER_IDS, plannerInput, servingsOf, START } from '../../test/arbitraries/week';
import type { DayContext, PersonId } from '../context/types';
import { addDays } from '../dates';
import { weekDemand } from '../grocery/demand';
import { DEFAULT_SHARING } from '../household/visibility';
import { checkAll, isWeekValid } from '../planner';
import { cellKey } from '../planner/cells';
import type { PlannedMeal, PlannerInput, PlannerRecipe, WeekPlanDraft } from '../planner/types';
import type { RecipeContent } from '../recipes/types';
import {
  applySwap,
  carryDrift,
  carryFrom,
  carryRootsOf,
  forCheck,
  generateCarried,
  loadPersonWeekDoc,
  loadWeekDoc,
  offeredCarry,
  splitDraft,
  swapOptions,
  weekViewFor,
  type WeekDoc,
} from '.';

const PROTEINS = ['fish', 'poultry', 'eggs', 'redMeat', 'pork', 'dairy', 'seafood'] as const;
const POOL: PlannerRecipe[] = Array.from({ length: 16 }, (_, i) =>
  recipe(`r-${String(i).padStart(3, '0')}`, { protein: PROTEINS[i % PROTEINS.length] ?? 'none' }),
);
const NEXT = addDays(START, 7);
const shift = (d: readonly DayContext[]): DayContext[] =>
  d.map((x) => ({ ...x, date: addDays(x.date, 7) }));
const S = (i: number, meal: 'lunch' | 'dinner') => cellKey(addDays(START, i), meal, 'shared', null);
const SUNDAY_BATCH: PlannerInput['household'] = {
  equipment: [],
  rhythm: { kind: 'batch', batchDays: [6], fridgeDays: 3, useFreezer: false },
};

/** Week W: everyone home, a Sunday batch with 3 fridge days, next week's days ahead. */
function weekW(o: Partial<PlannerInput> = {}): PlannerInput {
  return plannerInput({
    days: days([A, B]),
    recipes: POOL,
    household: SUNDAY_BATCH,
    ahead: { days: shift(days([A, B])) },
    ...o,
  });
}

function draftOf(inp: PlannerInput): WeekPlanDraft {
  const r = generateCarried(inp);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.value;
}

function stored(inp: PlannerInput, carryIn: PlannerInput['carryIn'] = []) {
  const draft = draftOf(inp);
  const servings = servingsOf({ ...draft, meals: [...draft.meals, ...(draft.ahead ?? [])] }, inp);
  return { draft, ...splitDraft(draft, inp.days, servings, {}, inp.household.rhythm, carryIn) };
}

/** Week W+1 built from the stored W as the server does: carried leftovers fixed. */
function weekNext(prev: Pick<WeekDoc, 'meals' | 'ahead'> | null, o: Partial<PlannerInput> = {}) {
  const base = plannerInput({
    start: NEXT,
    days: shift(days([A, B])),
    recipes: POOL,
    household: { ...SUNDAY_BATCH, rhythm: { ...SUNDAY_BATCH.rhythm, kind: 'everyMeal' } },
    ...o,
  });
  const carry = carryFrom(prev, base.days);
  const inp = { ...base, fixed: carry.fixed, carryIn: carry.carryIn };
  return { inp, ...stored(inp, carry.carryIn) };
}

describe('W stores its meals ahead (032e AC10)', () => {
  const inp = weekW();
  const w = stored(inp);

  it('the doc holds the meals ahead and their servings, and loads', () => {
    const ahead = w.household.ahead ?? [];
    expect(ahead.length).toBe(6);
    expect(new Set(ahead.map((m) => m.date))).toEqual(
      new Set([addDays(START, 7), addDays(START, 8), addDays(START, 9)]),
    );
    const served = new Set(w.household.servings.map((s) => s.mealKey));
    for (const m of ahead) expect(served.has(m.key)).toBe(true);
    expect(loadWeekDoc(w.household, MEMBER_IDS)).toMatchObject({ ok: true });
    expect(isWeekValid(checkAll(...forCheck(w.household, w.persons), inp))).toBe(true);
    // The gate without the days ahead judges each meal ahead as it describes itself.
    const noDays = { ...inp };
    delete (noDays as { ahead?: unknown }).ahead;
    expect(isWeekValid(checkAll(...forCheck(w.household, w.persons), noDays))).toBe(true);
  });

  it('the loader refuses a tampered meal ahead or carry-in', () => {
    const [first, ...rest] = w.household.ahead ?? [];
    if (!first) throw new Error('fixture');
    const bad = (ahead: unknown, o: Record<string, unknown> = {}) =>
      loadWeekDoc({ ...w.household, ahead, ...o }, MEMBER_IDS).ok;
    expect(bad([{ ...first, date: addDays(START, 14) }, ...rest])).toBe(false);
    expect(bad([{ ...first, leftoverOf: 'nope' }, ...rest])).toBe(false);
    expect(bad([{ ...first, leftoverOf: null }, ...rest])).toBe(false);
    expect(bad([{ ...first, recipeId: 'bank:x' }, ...rest])).toBe(false);
    expect(bad([{ ...first, key: 'x' }, ...rest])).toBe(false);
    expect(bad([first, first, ...rest])).toBe(false);
    // `cooksFor` is derived over the week and the meals ahead: dropping one is refused.
    expect(bad(rest)).toBe(false);
    expect(bad(w.household.ahead)).toBe(true);
    const root = {
      key: cellKey(addDays(START, -1), 'dinner', 'shared', null),
      date: addDays(START, -1),
      meal: 'dinner',
      eaters: [A, B],
      recipeId: 'r-000',
    };
    expect(bad(w.household.ahead, { carryIn: [root] })).toBe(true);
    expect(bad(w.household.ahead, { carryIn: [{ ...root, date: START }] })).toBe(false);
    expect(bad(w.household.ahead, { carryIn: [{ ...root, date: addDays(START, -8) }] })).toBe(
      false,
    );
    expect(bad(w.household.ahead, { carryIn: [{ ...root, recipeId: 'bank:x' }] })).toBe(false);
    expect(bad(w.household.ahead, { carryIn: [{ ...root, key: S(0, 'lunch') }] })).toBe(false);
    expect(bad(w.household.ahead, { carryIn: [root, root] })).toBe(false);
    expect(bad(w.household.ahead, { carryIn: [{ ...root, extra: 1 }] })).toBe(false);
    expect(bad(w.household.ahead, { carryIn: [{ ...root, aheadEaters: [B] }] })).toBe(true);
    expect(bad(w.household.ahead, { carryIn: [{ ...root, aheadEaters: [B, B] }] })).toBe(false);
    expect(bad(w.household.ahead, { carryIn: [{ ...root, aheadEaters: ['x'] }] })).toBe(false);
  });

  it('a person doc may key a serving next week, never later', () => {
    const serving = { key: S(8, 'lunch'), scale: 1, gaps: [], fit: 'within', why: ['fitsSlot'] };
    const doc = { v: 1, meals: [], servings: [serving], ruleShort: [] };
    expect(loadPersonWeekDoc(doc, A, START).ok).toBe(true);
    const late = { ...doc, servings: [{ ...serving, key: S(14, 'lunch') }] };
    expect(loadPersonWeekDoc(late, A, START).ok).toBe(false);
  });

  it('W’s list buys the meals ahead (their root is in W)', () => {
    const contents = new Map<string, RecipeContent>(
      POOL.map((r) => [
        r.id,
        {
          v: 1,
          name: r.id,
          servings: 2,
          meals: ['lunch', 'dinner'],
          totalMinutes: 15,
          activeMinutes: 10,
          effort: 'easy',
          equipment: [],
          protein: 'fish',
          tags: [],
          ingredients: [{ key: 'a', name: 'Rice', qty: 100, unit: 'g', foodId: 'f-rice' }],
          steps: ['x'],
        } as unknown as RecipeContent,
      ]),
    );
    const demand = (meals: readonly PlannedMeal[]) =>
      weekDemand({
        from: START,
        meals,
        servings: w.household.servings,
        personalMeals: [],
        recipes: contents,
        guests: [],
      }).demand.reduce((s, d) => s + (d.qty ?? 0), 0);
    const ahead = w.household.ahead ?? [];
    expect(demand([...w.household.meals, ...ahead])).toBeGreaterThan(demand(w.household.meals));
  });
});

describe('W+1 takes over the meals ahead (032e AC10)', () => {
  const w = stored(weekW());

  it('each meal ahead still a W+1 cell becomes a fixed leftover resolved through carryIn', () => {
    const next = weekNext(w.household);
    const carried = next.household.meals.filter((m) => m.leftoverOf?.startsWith(START.slice(0, 8)));
    const ahead = w.household.ahead ?? [];
    expect(carried.map((m) => m.key).sort()).toEqual(ahead.map((m) => m.key).sort());
    for (const m of carried) {
      const a = ahead.find((x) => x.key === m.key);
      expect(m).toMatchObject({ recipeId: a?.recipeId, leftoverOf: a?.leftoverOf, cooksFor: [] });
    }
    expect(next.household.carryIn).toEqual(carryRootsOf(w.household));
    expect(loadWeekDoc(next.household, MEMBER_IDS)).toMatchObject({ ok: true });
    expect(isWeekValid(checkAll(...forCheck(next.household, next.persons), next.inp))).toBe(true);
    expect(carryDrift(w.household, next.household, A)).toBe(false);
  });

  it('W+1’s list does not buy the carried leftovers again', () => {
    const next = weekNext(w.household);
    const carriedKeys = new Set(
      next.household.meals.filter((m) => m.why.includes('leftover')).map((m) => m.key),
    );
    const counted = (carryIn: PlannerInput['carryIn']) =>
      weekDemand({
        from: NEXT,
        meals: next.household.meals.filter((m) => carriedKeys.has(m.key)),
        servings: next.household.servings,
        personalMeals: [],
        recipes: new Map(),
        guests: [],
        ...(carryIn ? { carryIn } : {}),
      }).missingRecipes;
    // Without carryIn each carried leftover would be bought (here: counted as a missing recipe).
    expect(counted(undefined)).toBeGreaterThan(0);
    expect(counted(next.household.carryIn)).toBe(0);
  });

  it('an unmatched meal ahead is dropped; a refused one is cooked fresh instead', () => {
    // A is out on next Monday lunch: that cell becomes B's individual cell, so it does not match.
    const outMonday = shift(
      days([A, B], (i) => (i === 0 ? { lunch: { diners: [B], out: [A], cook: B } } : {})),
    );
    const next = weekNext(w.household, { days: outMonday });
    expect(next.household.meals.some((m) => m.key === S(7, 'lunch'))).toBe(false);
    const fresh = next.household.meals.find(
      (m) => m.key === cellKey(addDays(START, 7), 'lunch', 'individual', B),
    );
    expect(fresh?.leftoverOf).toBeNull();
    // B no longer accepts leftovers: every shared carried leftover is dropped, the week still
    // generates, and no meal of B's is a leftover.
    const declined = weekNext(w.household, {
      eaters: [eater(A), eater(B, { acceptsLeftovers: false })],
    });
    expect(declined.household.meals.filter((m) => m.leftoverOf !== null)).toEqual([]);
    expect(
      isWeekValid(checkAll(...forCheck(declined.household, declined.persons), declined.inp)),
    ).toBe(true);
  });

  it('offeredCarry keeps only cooks whose recipe is offered and whose eaters are all members', () => {
    const carry = carryFrom(w.household, shift(days([A, B])));
    expect(carry.carryIn.length).toBeGreaterThan(0);
    expect(carry.fixed.length).toBeGreaterThan(0);
    const all = { recipeIds: new Set(POOL.map((r) => r.id)), memberIds: MEMBER_IDS };
    expect(offeredCarry(carry, all)).toEqual(carry);
    const [first] = carry.carryIn;
    if (!first) throw new Error('fixture');
    // The first cook's recipe is archived: it and its leftovers are dropped, nothing else.
    const archived = offeredCarry(carry, {
      ...all,
      recipeIds: new Set(POOL.map((r) => r.id).filter((id) => id !== first.recipeId)),
    });
    expect(archived.carryIn).toEqual(carry.carryIn.filter((c) => c.recipeId !== first.recipeId));
    const kept = new Set(archived.carryIn.map((c) => c.key));
    expect(archived.fixed).toEqual(
      carry.fixed.filter(
        (f) =>
          f.recipeId !== first.recipeId && f.leftoverOf !== undefined && kept.has(f.leftoverOf),
      ),
    );
    // A member left: every cook they ate is dropped with its leftovers.
    const gone = offeredCarry(carry, { ...all, memberIds: [A] });
    expect(gone.carryIn.every((c) => c.eaters.every((id) => id === A))).toBe(true);
    const roots = new Set(gone.carryIn.map((c) => c.key));
    expect(gone.fixed.every((f) => f.leftoverOf !== undefined && roots.has(f.leftoverOf))).toBe(
      true,
    );
    expect(offeredCarry(carry, { recipeIds: new Set(), memberIds: MEMBER_IDS })).toEqual({
      carryIn: [],
      fixed: [],
    });
  });

  it('drift: true once W’s meals ahead change after W+1 was generated', () => {
    const next = weekNext(w.household);
    const swapped: WeekDoc = {
      ...w.household,
      meals: w.household.meals.map((m) =>
        m.key === S(6, 'dinner') ? { ...m, recipeId: 'r-015' } : m,
      ),
      ahead: (w.household.ahead ?? []).map((m) =>
        m.leftoverOf === S(6, 'dinner') ? { ...m, recipeId: 'r-015' } : m,
      ),
    };
    expect(carryDrift(swapped, next.household, A)).toBe(true);
    expect(carryDrift(swapped, next.household, B)).toBe(true);
    expect(carryDrift({ ...w.household, ahead: [] }, next.household, A)).toBe(true);
    expect(carryDrift(null, next.household, A)).toBe(true);
    // A W+1 generated before W had meals ahead drifts once W has them.
    const early = weekNext(null);
    expect(early.household.carryIn).toBeUndefined();
    expect(carryDrift(null, early.household, A)).toBe(false);
    expect(carryDrift(w.household, early.household, A)).toBe(true);
  });

  it('privacy: a change to another member’s own cook never shows as drift to the viewer', () => {
    // A eats Sunday dinner alone and takes next Monday's lunch box from it; B is out.
    const soloSunday = days([A, B], (i) =>
      i === 6 ? { dinner: { diners: [A], out: [B], cook: A } } : {},
    );
    const nextDays = shift(
      days([A, B], (i) => (i === 0 ? { lunch: { diners: [B], lunchboxes: [A], cook: B } } : {})),
    );
    const prev = stored(weekW({ days: soloSunday, ahead: { days: nextDays } }));
    const solo = cellKey(addDays(START, 6), 'dinner', 'individual', A);
    const boxA = cellKey(addDays(START, 7), 'lunch', 'lunchbox', A);
    expect(prev.household.ahead?.find((m) => m.key === boxA)?.leftoverOf).toBe(solo);
    const next = weekNext(prev.household, { days: nextDays });
    expect(next.household.meals.find((m) => m.key === boxA)?.leftoverOf).toBe(solo);
    // A swaps their own Sunday dinner (and so the lunch box) to another dish.
    const changed: WeekDoc = {
      ...prev.household,
      meals: prev.household.meals.map((m) => (m.key === solo ? { ...m, recipeId: 'r-015' } : m)),
      ahead: (prev.household.ahead ?? []).map((m) =>
        m.leftoverOf === solo ? { ...m, recipeId: 'r-015' } : m,
      ),
    };
    expect(carryDrift(changed, next.household, A)).toBe(true);
    expect(carryDrift(changed, next.household, B)).toBe(false);
  });

  it('privacy: a hidden leftover ahead of a shared cook never shows as drift to the other eater', () => {
    // Twins: the shared Sunday dinner's only meal ahead is `owner`'s lunch box next Monday, or it
    // has none. `viewer` (who eats the dinner, not the box) swaps the dinner: their drift must be
    // the same in both twins, before and after (ADR-094 S4: the box may be hidden from them).
    const sunday = S(6, 'dinner');
    for (const [owner, viewer] of [
      [B, A],
      [A, B],
    ] as const) {
      const nextDays = shift(
        days([A, B], (i) =>
          i === 0 ? { lunch: { diners: [viewer], lunchboxes: [owner], cook: viewer } } : {},
        ),
      );
      const cook = w.household.meals.find((m) => m.key === sunday);
      if (!cook) throw new Error('fixture');
      const box: PlannedMeal = {
        ...cook,
        key: cellKey(addDays(START, 7), 'lunch', 'lunchbox', owner),
        date: addDays(START, 7),
        meal: 'lunch',
        kind: 'lunchbox',
        eaters: [owner],
        leftoverOf: sunday,
        cooksFor: [],
        why: ['leftover'],
      };
      const others = (w.household.ahead ?? []).filter((m) => m.leftoverOf !== sunday);
      const twin = (withBox: boolean): WeekDoc => ({
        ...w.household,
        ahead: withBox ? [...others, box] : others,
      });
      const swapped = (d: WeekDoc): WeekDoc => ({
        ...d,
        meals: d.meals.map((m) =>
          m.key === sunday || m.leftoverOf === sunday ? { ...m, recipeId: 'r-015' } : m,
        ),
        ahead: (d.ahead ?? []).map((m) =>
          m.leftoverOf === sunday ? { ...m, recipeId: 'r-015' } : m,
        ),
      });
      const drift = (withBox: boolean, who: PersonId) => {
        const next = weekNext(twin(withBox), { days: nextDays });
        return [
          carryDrift(twin(withBox), next.household, who),
          carryDrift(swapped(twin(withBox)), next.household, who),
        ];
      };
      expect(drift(true, viewer)).toEqual(drift(false, viewer));
      expect(drift(true, viewer)).toEqual([false, false]);
      // The box's eater sees the change to their own leftover.
      expect(drift(true, owner)).toEqual([false, true]);
    }
  });

  it('a swap of a carried leftover in W+1 detaches it (the gate resolves carryIn)', () => {
    const next = weekNext(w.household);
    const key = S(7, 'lunch');
    expect(next.household.meals.find((m) => m.key === key)?.leftoverOf).not.toBeNull();
    const [pick] = swapOptions(next.inp, next.household, next.persons, key, A) ?? [];
    expect(pick).toBeDefined();
    const r = applySwap(next.inp, next.household, next.persons, MEMBER_IDS, key, A, pick ?? '', {});
    if (!r.ok) throw new Error(r.error);
    expect(r.household.meals.find((m) => m.key === key)?.leftoverOf).toBeNull();
    expect(r.household.carryIn).toEqual(next.household.carryIn);
    expect(loadWeekDoc(r.household, MEMBER_IDS).ok).toBe(true);
    // Without carryIn the gate cannot resolve the carried leftovers.
    const blind = { ...next.inp, carryIn: [] };
    expect(isWeekValid(checkAll(...forCheck(next.household, next.persons), blind))).toBe(false);
  });
});

describe('swap and projection with meals ahead (032e)', () => {
  const inp = weekW();
  const w = stored(inp);

  it('swapping a Sunday cook moves its meals ahead and their servings', () => {
    const cook = w.household.meals.find((m) => m.key === S(6, 'dinner'));
    const ahead = (w.household.ahead ?? []).filter((m) => m.leftoverOf === S(6, 'dinner'));
    expect(ahead.length).toBeGreaterThan(0);
    const pick = POOL.find(
      (r) => r.id !== cook?.recipeId && !w.household.meals.some((m) => m.recipeId === r.id),
    );
    const r = applySwap(
      inp,
      w.household,
      w.persons,
      MEMBER_IDS,
      S(6, 'dinner'),
      A,
      pick?.id ?? '',
      {},
    );
    if (!r.ok) throw new Error(r.error);
    for (const a of ahead)
      expect(r.household.ahead?.find((m) => m.key === a.key)?.recipeId).toBe(pick?.id);
    expect(loadWeekDoc(r.household, MEMBER_IDS).ok).toBe(true);
    const served = r.household.servings.filter((s) => ahead.some((a) => a.key === s.mealKey));
    expect(served.length).toBe(ahead.length * 2);
  });

  it('the view names the carried roots behind visible leftovers, by key, date and meal only', () => {
    const next = weekNext(w.household);
    const members = MEMBER_IDS.map((id) => ({ id, displayName: id, sharing: DEFAULT_SHARING }));
    const view = weekViewFor(A, next.household, null, members);
    const roots = new Set(view.meals.flatMap((m) => (m.leftoverOf ? [m.leftoverOf] : [])));
    const expected = (next.household.carryIn ?? [])
      .filter((r) => roots.has(r.key))
      .map((r) => ({ key: r.key, date: r.date, meal: r.meal }));
    expect(expected.length).toBeGreaterThan(0);
    expect(view.carried).toEqual(expected);
    // A week with nothing carried has no `carried` at all (unchanged bytes).
    expect(weekViewFor(A, w.household, null, members)).not.toHaveProperty('carried');
  });

  it('a carried root behind a leftover the viewer may not see is never named', () => {
    const root = {
      key: S(-1, 'dinner'),
      date: addDays(START, -1),
      meal: 'dinner' as const,
      eaters: [B],
      recipeId: 'r-000',
    };
    const box: PlannedMeal = {
      key: cellKey(START, 'lunch', 'lunchbox', B),
      date: START,
      meal: 'lunch',
      kind: 'lunchbox',
      eaters: [B],
      cook: null,
      minutes: 0,
      recipeId: 'r-000',
      leftoverOf: root.key,
      cooksFor: [],
      why: ['leftover'],
    };
    const doc: WeekDoc = { ...w.household, meals: [box], ahead: [], carryIn: [root] };
    const members = [
      { id: A, displayName: 'A', sharing: DEFAULT_SHARING },
      { id: B, displayName: 'B', sharing: { ...DEFAULT_SHARING, personalMeals: false } },
    ];
    expect(weekViewFor(A, doc, null, members)).not.toHaveProperty('carried');
    expect(weekViewFor(B, doc, null, members).carried).toEqual([
      { key: root.key, date: root.date, meal: 'dinner' },
    ]);
  });

  it('a shared cook’s cooksFor hides a hidden meal ahead; the view keeps servings in the week', () => {
    // B's lunch box next Monday is a leftover of Sunday dinner; B hides meal names.
    const box = cellKey(addDays(START, 7), 'lunch', 'lunchbox', B);
    const sunday = w.household.meals.find((m) => m.key === S(6, 'dinner'));
    if (!sunday) throw new Error('fixture');
    const doc: WeekDoc = {
      ...w.household,
      meals: w.household.meals.map((m) =>
        m.key === sunday.key ? { ...m, cooksFor: [...m.cooksFor, box] } : m,
      ),
      ahead: [
        ...(w.household.ahead ?? []),
        {
          ...sunday,
          key: box,
          date: addDays(START, 7),
          meal: 'lunch',
          kind: 'lunchbox',
          eaters: [B],
          leftoverOf: sunday.key,
          cooksFor: [],
          why: ['leftover'],
        },
      ],
    };
    const members = [
      { id: A, displayName: 'A', sharing: DEFAULT_SHARING },
      { id: B, displayName: 'B', sharing: { ...DEFAULT_SHARING, personalMeals: false } },
    ];
    const seenByA = weekViewFor(A, doc, null, members).meals.find((m) => m.key === sunday.key);
    expect(seenByA?.cooksFor).not.toContain(box);
    const seenByB = weekViewFor(B, doc, null, members).meals.find((m) => m.key === sunday.key);
    expect(seenByB?.cooksFor).toContain(box);
    const mine = weekViewFor(A, w.household, null, members).mine.servings;
    expect(mine.every((s) => w.household.meals.some((m) => m.key === s.mealKey))).toBe(true);
  });
});
