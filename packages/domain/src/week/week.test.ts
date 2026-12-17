import { describe, expect, it } from 'vitest';
import { eater } from '../../test/arbitraries/planner';
import {
  A,
  B,
  draftOf,
  MEMBER_IDS,
  PLAN,
  plannerInput,
  servingsOf,
  START,
  weekDays,
} from '../../test/arbitraries/week';
import type { DayContext } from '../context/types';
import { addDays } from '../dates';
import { DEFAULT_SHARING } from '../household/visibility';
import { cellKey } from '../planner/cells';
import { checkAll, isWeekValid } from '../planner';
import { PLANNER_QUOTAS } from '../planner/bounds';
import { personalKey } from '../planner/personal';
import type { PersonalMeal, PlannerInput } from '../planner/types';
import {
  afterEdit,
  attendanceOf,
  contextDrift,
  defaultEater,
  dropPastPersonal,
  forCheck,
  loadPersonWeekDoc,
  loadWeekDoc,
  plannedMealFacetMap,
  recentFrom,
  setApproval,
  splitDraft,
  weekStatus,
  weekViewFor,
  withoutPastDays,
  type PersonWeekDoc,
  type WeekDoc,
} from '.';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

function build(inp: PlannerInput = plannerInput()) {
  const draft = draftOf(inp);
  return { inp, draft, ...splitDraft(draft, inp.days, servingsOf(draft, inp)) };
}

/** A shares nothing about their own meals (meal names are on by default, 012b). */
const PRIVATE = { ...DEFAULT_SHARING, personalMeals: false, portions: false };
const MEMBERS = [
  { id: A, displayName: 'Pessoa A', sharing: PRIVATE },
  { id: B, displayName: 'Pessoa B', sharing: DEFAULT_SHARING },
] as const;

const person = (persons: Readonly<Record<string, PersonWeekDoc>>, id: string): PersonWeekDoc => {
  const p = persons[id];
  if (!p) throw new Error(`no person doc for ${id}`);
  return p;
};

describe('defaultEater / recentFrom (033a input)', () => {
  it('AC3: a member without a plan gets the pre-028 defaults', () => {
    expect(defaultEater(A, null)).toEqual({
      memberId: A,
      rules: null,
      dayTypes: ['rest', 'rest', 'rest', 'rest', 'rest', 'rest', 'rest'],
      sensitivities: [],
      avoidTags: [],
      blocked: [],
      excludedFoodIds: [],
      smallOkWeeklyCap: null,
      personalSlots: null,
    });
    expect(defaultEater(A, PLAN).rules).toBe(PLAN);
  });

  it('AC3: recent is the shared recipes of stored weeks within 7 days before start', () => {
    const { household } = build();
    const prevStart = addDays(START, -7);
    const prev: WeekDoc = {
      ...household,
      start: prevStart,
      meals: household.meals.map((m) => ({ ...m, date: addDays(m.date, -7) })),
    };
    const recent = recentFrom([prev, household], START);
    const shared = prev.meals.filter((m) => m.kind === 'shared' && m.recipeId !== null);
    expect(recent).toEqual(
      shared
        .map((m) => ({ recipeId: m.recipeId ?? '', date: m.date }))
        .sort((x, y) =>
          x.date === y.date ? (x.recipeId < y.recipeId ? -1 : 1) : x.date < y.date ? -1 : 1,
        ),
    );
    expect(recent.every((r) => r.date >= addDays(START, -PLANNER_QUOTAS.recentDays))).toBe(true);
    expect(recentFrom([household], START)).toEqual([]);
  });
});

describe('splitDraft / load (033a)', () => {
  it('round-trips both documents through the fail-closed loaders', () => {
    const { household, persons } = build();
    expect(loadWeekDoc(clone(household), MEMBER_IDS)).toEqual({ ok: true, value: household });
    for (const id of MEMBER_IDS)
      expect(loadPersonWeekDoc(clone(person(persons, id)), id, START)).toEqual({
        ok: true,
        value: persons[id],
      });
  });

  it('the household doc has no personal data and an empty approval state', () => {
    const { household, draft } = build();
    expect(Object.keys(household).sort()).toEqual(
      [
        'approvedAt',
        'approvedBy',
        'days',
        'meals',
        'relaxed',
        'seed',
        'servings',
        'start',
        'stats',
        'v',
      ].sort(),
    );
    expect(household.seed).toBe(draft.seed);
    expect(household.approvedBy).toEqual([]);
    expect(household.approvedAt).toBeNull();
    expect(JSON.stringify(household)).not.toContain('personal');
  });

  it('person docs hold the personal meals, private servings and ruleShort', () => {
    const inp = plannerInput({}, [defaultEater(A, PLAN), defaultEater(B, null)]);
    const { persons, draft } = build(inp);
    expect(person(persons, A)).toEqual({ v: 1, ...draft.personal[A] });
    expect(person(persons, B).servings).toEqual([]);
    expect(person(persons, B).meals.length).toBeGreaterThan(0);
  });

  it('rejects junk, unknown keys, foreign members, bad keys and unknown codes', () => {
    const { household, persons } = build();
    const bad = (mut: (d: Record<string, unknown>) => void): boolean => {
      const d = clone(household) as unknown as Record<string, unknown>;
      mut(d);
      return loadWeekDoc(d, MEMBER_IDS).ok;
    };
    for (const raw of [null, undefined, 1, 'x', [], {}])
      expect(loadWeekDoc(raw, MEMBER_IDS).ok).toBe(false);
    expect(bad((d) => (d.extra = 1))).toBe(false);
    expect(bad((d) => (d.v = 2))).toBe(false);
    expect(bad((d) => (d.start = addDays(START, 1)))).toBe(false);
    expect(bad((d) => (d.approvedBy = ['m-c']))).toBe(false);
    expect(bad((d) => (d.relaxed = ['nope']))).toBe(false);
    const meals = (d: Record<string, unknown>) => d.meals as Record<string, unknown>[];
    const first = (d: Record<string, unknown>): Record<string, unknown> => meals(d)[0] ?? {};
    expect(bad((d) => (first(d).key = 'x'))).toBe(false);
    expect(bad((d) => (first(d).why = ['fitsSlot']))).toBe(false);
    expect(bad((d) => (first(d).eaters = ['m-c']))).toBe(false);
    expect(bad((d) => (first(d).ruleShort = []))).toBe(false);
    expect(bad((d) => meals(d).pop())).toBe(false);
    // A member who left: the stored doc no longer matches the household (fail closed).
    expect(loadWeekDoc(clone(household), [A]).ok).toBe(false);

    const p = clone(person(persons, A)) as unknown as Record<string, unknown>;
    expect(loadPersonWeekDoc(p, B, START).ok).toBe(false); // keys name A
    expect(loadPersonWeekDoc(p, A, addDays(START, 7)).ok).toBe(false); // other week
    expect(loadPersonWeekDoc({ ...p, gaps: [] }, A, START).ok).toBe(false);
    expect(loadPersonWeekDoc({ ...p, ruleShort: [1] }, A, START).ok).toBe(false);
    // 028e2: own relaxation codes are optional (absent before), a set of known codes.
    expect(p.relaxed).toBeDefined();
    const noCodes = { ...p };
    delete noCodes.relaxed;
    expect(loadPersonWeekDoc(noCodes, A, START).ok).toBe(true);
    expect(loadPersonWeekDoc({ ...p, relaxed: ['variety', 'knownRatio'] }, A, START).ok).toBe(true);
    expect(loadPersonWeekDoc({ ...p, relaxed: ['nope'] }, A, START).ok).toBe(false);
    expect(loadPersonWeekDoc({ ...p, relaxed: ['variety', 'variety'] }, A, START).ok).toBe(false);
    expect(loadPersonWeekDoc({ ...p, relaxed: true }, A, START).ok).toBe(false);
  });

  it('issues carry codes and paths only, never stored text', () => {
    const { household } = build();
    const d = clone(household) as unknown as { meals: { recipeId: string }[] };
    if (d.meals[0]) d.meals[0].recipeId = '§'.repeat(500);
    const r = loadWeekDoc(d, MEMBER_IDS);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('§');
  });
});

describe('load issue codes (033a)', () => {
  type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
  type Path = readonly (string | number)[];
  /** A mutation of a stored doc: set a path, append a copy of a path to a list, or drop the last. */
  type Mut = readonly ['set', Path, Json] | readonly ['push', Path, Path] | readonly ['pop', Path];
  const get = (root: Json, path: Path): Json =>
    path.reduce<Json>((n, k) => (n as Record<string | number, Json>)[k] ?? null, root);
  const apply = (doc: unknown, m: Mut): Json => {
    const d = JSON.parse(JSON.stringify(doc)) as Json;
    if (m[0] === 'set') {
      const parent = get(d, m[1].slice(0, -1)) as Record<string | number, Json>;
      parent[m[1][m[1].length - 1] ?? ''] = m[2];
    } else if (m[0] === 'push') (get(d, m[1]) as Json[]).push(get(d, m[2]));
    else (get(d, m[1]) as Json[]).pop();
    return d;
  };
  const codes = (r: { ok: boolean; issues?: readonly { code: string }[] }) =>
    r.ok ? [] : [...new Set((r.issues ?? []).map((i) => i.code))];
  const inp = plannerInput({}, [defaultEater(A, PLAN), defaultEater(B, null)]);
  const { household, persons } = build(inp);
  const filled = household.meals.findIndex((m) => m.recipeId !== null);
  /** A's private servings on shared cells with B's personal meals: a valid doc for B. */
  const pa = person(persons, A);
  const mixed: PersonWeekDoc = {
    ...pa,
    servings: pa.servings.filter((x) => x.key.includes(':shared:')),
    meals: person(persons, B).meals,
  };
  const lunch = ['days', 0, 'meals', 'lunch'] as const;

  it.each<[string, Mut, string]>([
    ['version', ['set', ['v'], 2], 'badVersion'],
    ['start not a Monday', ['set', ['start'], addDays(START, 1)], 'badDate'],
    ['seed out of range', ['set', ['seed'], -1], 'outOfBounds'],
    ['seed not a number', ['set', ['seed'], 'x'], 'badShape'],
    ['six days', ['pop', ['days']], 'badShape'],
    ['weekday', ['set', ['days', 0, 'weekday'], 3], 'badShape'],
    ['holiday', ['set', ['days', 0, 'holiday'], 'x'], 'badShape'],
    ['attendance list', ['set', [...lunch, 'attendance'], []], 'badShape'],
    [
      'attendance of a stranger',
      ['set', [...lunch, 'attendance'], { 'm-c': { value: 'home', source: 'pattern' } }],
      'unknownMember',
    ],
    [
      'attendance code',
      ['set', [...lunch, 'attendance'], { [A]: { value: 'x', source: 'pattern' } }],
      'badCode',
    ],
    [
      'diner twice',
      ['push', ['days', 2, 'meals', 'lunch', 'out'], ['days', 2, 'meals', 'lunch', 'diners', 0]],
      'duplicateKey',
    ],
    ['dinner lunch box', ['set', ['days', 2, 'meals', 'dinner', 'lunchboxes'], [A]], 'badShape'],
    ['meals not a list', ['set', ['meals'], {}], 'badShape'],
    ['too many meals', ['set', ['meals'], Array.from({ length: 200 }, () => 0)], 'tooMany'],
    [
      'leftover of itself',
      ['set', ['meals', 0, 'leftoverOf'], household.meals[0]?.key ?? ''],
      'badKey',
    ],
    ['leftover of nothing', ['set', ['meals', 0, 'leftoverOf'], 'nope'], 'badKey'],
    ['filled and unfilled', ['set', ['meals', filled, 'unfilled'], 'noCookTime'], 'badShape'],
    ['why twice', ['set', ['meals', 0, 'why'], ['known', 'known']], 'duplicateKey'],
    ['serving twice', ['push', ['servings'], ['servings', 0]], 'duplicateKey'],
    ['serving of a non-eater', ['set', ['servings', 0, 'mealKey'], 'nope'], 'badKey'],
    ['serving scale', ['set', ['servings', 0, 'scale'], 0.3], 'outOfBounds'],
    [
      'component qty',
      ['set', ['servings', 0, 'components'], [{ foodId: 'f-oil', qty: 0, unit: 'g' }]],
      'outOfBounds',
    ],
    [
      'component unit',
      ['set', ['servings', 0, 'components'], [{ foodId: 'f-oil', qty: 5, unit: 'kg' }]],
      'badCode',
    ],
    ['stats', ['set', ['stats', 'cells'], -1], 'outOfBounds'],
    ['relaxed code', ['set', ['relaxed'], ['x']], 'badCode'],
    ['approvedAt', ['set', ['approvedAt'], 'x'], 'badDate'],
    ['approvedBy twice', ['set', ['approvedBy'], [A, A]], 'duplicateKey'],
    ['id with control chars', ['set', ['meals', filled, 'recipeId'], 'r\u0000'], 'badId'],
  ])('household: %s', (_, mut, code) => {
    expect(codes(loadWeekDoc(apply(household, mut), MEMBER_IDS))).toContain(code);
  });

  it.each<[string, Mut, string]>([
    ['version', ['set', ['v'], 0], 'badVersion'],
    ['meal twice', ['push', ['meals'], ['meals', 0]], 'duplicateKey'],
    ['slot code', ['set', ['meals', 0, 'slot'], 'brunch'], 'badCode'],
    ['meal fit', ['set', ['meals', 0, 'fit'], 'noSlot'], 'badCode'],
    [
      'item portions',
      [
        'set',
        ['meals', 0, 'items'],
        [{ groupId: 'g', equivalent: 0, foodId: null, portions: -1, grams: 1 }],
      ],
      'outOfBounds',
    ],
    ['gap bucket', ['set', ['meals', 0, 'gaps'], [{ bucket: 1.5, portions: 1 }]], 'outOfBounds'],
    ['serving key', ['set', ['servings', 0, 'key'], 'x'], 'badKey'],
    ['serving twice', ['push', ['servings'], ['servings', 0]], 'duplicateKey'],
    [
      "serving of A's own cell",
      ['set', ['servings', 0, 'key'], cellKey(START, 'lunch', 'lunchbox', A)],
      'badKey',
    ],
    [
      'serving lunch box at dinner',
      ['set', ['servings', 0, 'key'], cellKey(START, 'dinner', 'lunchbox', B)],
      'badKey',
    ],
    ['serving why', ['set', ['servings', 0, 'why'], ['known']], 'badCode'],
    ['ruleShort twice', ['set', ['ruleShort'], ['x', 'x']], 'duplicateKey'],
  ])('person: %s', (_, mut, code) => {
    expect(mixed.servings.length).toBeGreaterThan(0);
    expect(mixed.meals.length).toBeGreaterThan(0);
    expect(loadPersonWeekDoc(clone(mixed), B, START).ok).toBe(true);
    expect(codes(loadPersonWeekDoc(apply(mixed, mut), B, START))).toContain(code);
  });
});

describe('forCheck / withoutPastDays (033a)', () => {
  it('AC4: the stored docs pass the full checkAll gate', () => {
    const { household, persons, inp } = build();
    expect(isWeekValid(checkAll(...forCheck(household, persons), inp))).toBe(true);
  });

  it('AC2: past days get no diners or lunch boxes; today and later are unchanged', () => {
    const days = weekDays();
    const today = addDays(START, 2);
    const out = withoutPastDays(days, today);
    expect(out.slice(2)).toEqual(days.slice(2));
    for (const d of out.slice(0, 2))
      for (const meal of ['lunch', 'dinner'] as const) {
        expect(d.meals[meal].diners).toEqual([]);
        expect(d.meals[meal].lunchboxes).toEqual([]);
        expect(d.meals[meal].cook).toBeNull();
        expect([...d.meals[meal].out].sort()).toEqual([A, B]);
      }
    const inp = plannerInput({ days: out });
    const { household, persons } = build(inp);
    expect(household.meals.every((m) => m.date >= today)).toBe(true);
    const mine = dropPastPersonal(person(persons, A).meals, today);
    expect(mine.every((m) => m.date >= today)).toBe(true);
    expect(mine.length).toBeLessThan(person(persons, A).meals.length);
  });
});

describe('approval (033a, AC7)', () => {
  it('is aprovada once every member approved, then stays', () => {
    const { household } = build();
    const today = START;
    expect(weekStatus(household, MEMBER_IDS)).toBe('proposta');
    const one = setApproval(household, MEMBER_IDS, A, true, today);
    expect(one.approvedBy).toEqual([A]);
    expect(weekStatus(one, MEMBER_IDS)).toBe('proposta');
    const both = setApproval(one, MEMBER_IDS, B, true, today);
    expect(weekStatus(both, MEMBER_IDS)).toBe('aprovada');
    expect(both.approvedAt).toBe(today);
    const undone = setApproval(both, MEMBER_IDS, A, false, today);
    expect(undone.approvedBy).toEqual([B]);
    expect(weekStatus(undone, MEMBER_IDS)).toBe('aprovada');
    expect(setApproval(household, MEMBER_IDS, 'm-c', true, today)).toEqual(household);
  });

  it('a shared edit clears the others while proposta; own edits clear nothing', () => {
    const { household } = build();
    const both = setApproval(
      setApproval(household, [A, B, 'm-x'], A, true, START),
      [A, B, 'm-x'],
      B,
      true,
      START,
    );
    const three = [A, B, 'm-x'];
    expect(afterEdit(both, three, A, 'shared').approvedBy).toEqual([A]);
    expect(afterEdit(both, three, A, 'individual')).toEqual(both);
    expect(afterEdit(both, three, A, 'lunchbox')).toEqual(both);
    expect(afterEdit(both, three, A, 'personal')).toEqual(both);
    const approved = setApproval(both, MEMBER_IDS, B, true, START);
    expect(afterEdit(approved, MEMBER_IDS, A, 'shared')).toEqual(approved);
  });

  it('a shared edit keeps approvals on a doc every member approved but with no approvedAt', () => {
    const { household } = build();
    const doc = { ...household, approvedBy: [...MEMBER_IDS], approvedAt: null };
    expect(loadWeekDoc(clone(doc), MEMBER_IDS).ok).toBe(true);
    expect(weekStatus(doc, MEMBER_IDS)).toBe('aprovada');
    const after = afterEdit(doc, MEMBER_IDS, A, 'shared');
    expect(after).toEqual(doc);
    expect(weekStatus(after, MEMBER_IDS)).toBe('aprovada');
  });
});

describe('view (033a, AC5/AC6)', () => {
  it('plannedMealFacetMap: shared is household; single-eater cells hide the dish under mealName', () => {
    expect(Object.values(plannedMealFacetMap('shared')).every((f) => f === 'household')).toBe(true);
    for (const kind of ['individual', 'lunchbox'] as const) {
      const m = plannedMealFacetMap(kind);
      const hidden = Object.entries(m)
        .filter(([, f]) => f !== 'household')
        .map(([k]) => k)
        .sort();
      expect(hidden).toEqual(['cooksFor', 'extras', 'leftoverOf', 'recipeId', 'unfilled', 'why']);
      expect(new Set(Object.values(m))).toEqual(new Set(['household', 'mealName']));
    }
  });

  it("B sees shared meals, A's single-eater cells without the dish, and only B's own personal data", () => {
    const { household, persons } = build();
    const v = weekViewFor(B, household, person(persons, B), MEMBERS);
    expect(v.members).toEqual([
      { id: A, displayName: 'Pessoa A', isSelf: false, approved: false },
      { id: B, displayName: 'Pessoa B', isSelf: true, approved: false },
    ]);
    expect(v.status).toBe('proposta');
    expect(v.listReady).toBe(false);
    const box = v.meals.find((m) => m.key === cellKey(START, 'lunch', 'lunchbox', A));
    expect(box).toBeDefined();
    expect(box && 'recipeId' in box).toBe(false);
    expect(box && 'why' in box).toBe(false);
    const own = v.meals.find((m) => m.key === cellKey(START, 'lunch', 'individual', B));
    expect(own && 'recipeId' in own).toBe(true);
    expect(v.mine.meals.every((m) => m.key.endsWith(`:${B}`))).toBe(true);
    expect(v.mine.servings.every((s) => s.memberId === B)).toBe(true);
    expect(JSON.stringify(v)).not.toContain(personalKey(START, 'breakfast', A));
  });

  it("A's lunch box name reaches B when A shares meal names", () => {
    const { household, persons } = build();
    const members = [
      { ...MEMBERS[0], sharing: { ...DEFAULT_SHARING, personalMeals: true } },
      MEMBERS[1],
    ];
    const v = weekViewFor(B, household, person(persons, B), members);
    const box = v.meals.find((m) => m.key === cellKey(START, 'lunch', 'lunchbox', A));
    expect(box && 'recipeId' in box).toBe(true);
  });

  it('fails closed: a cell of someone not in members is hidden; no person doc means no mine', () => {
    const { household } = build();
    const v = weekViewFor(B, household, null, [MEMBERS[1]]);
    const box = v.meals.find((m) => m.key === cellKey(START, 'lunch', 'lunchbox', A));
    expect(box && 'recipeId' in box).toBe(false);
    expect(v.mine.meals).toEqual([]);
  });

  it('relaxed is the viewer’s own (028e2): from their person doc, never the week’s codes', () => {
    const { household, persons } = build();
    const relaxed = { ...household, relaxed: ['variety' as const] };
    const own = (id: string, codes: NonNullable<PersonWeekDoc['relaxed']>) => ({
      ...person(persons, id),
      relaxed: codes,
    });
    // B's cells did not relax, A's did: B never reads the week's (A's) codes.
    expect(weekViewFor(B, relaxed, own(B, []), MEMBERS).relaxed).toBe(false);
    expect(weekViewFor(A, relaxed, own(A, ['variety']), MEMBERS).relaxed).toBe(true);
    expect(weekViewFor(A, household, own(A, ['knownRatio']), MEMBERS).relaxed).toBe(true);
    // Fail closed: no person doc, or one stored before 028e2 without codes, reads not relaxed.
    expect(weekViewFor(B, relaxed, null, MEMBERS).relaxed).toBe(false);
    const legacy = { ...person(persons, B) };
    delete (legacy as { relaxed?: unknown }).relaxed;
    expect(weekViewFor(B, relaxed, legacy, MEMBERS).relaxed).toBe(false);
  });

  it('mine lists own personal meals with food ids', () => {
    const { household, persons } = build();
    const p = person(persons, A);
    const item: PersonalMeal = {
      key: personalKey(START, 'breakfast', A),
      date: START,
      slot: 'breakfast',
      recipeId: null,
      scale: 1,
      items: [{ groupId: 'g', equivalent: 0, foodId: 'f-apple', portions: 1, grams: 150 }],
      gaps: [],
      fit: 'within',
      why: ['fitsSlot'],
    };
    const v = weekViewFor(A, household, { ...p, meals: [item] }, MEMBERS);
    expect(v.mine.meals).toEqual([
      { key: item.key, date: START, slot: 'breakfast', recipeId: null, foodIds: ['f-apple'] },
    ]);
  });

  it('attendance per (date, meal, member) comes from the stored cells', () => {
    const { household } = build();
    const att = attendanceOf(household, MEMBER_IDS);
    expect(att[`${START}:lunch`]).toEqual({ [A]: 'lunchbox', [B]: 'home' });
    expect(att[`${addDays(START, 1)}:dinner`]).toEqual({ [A]: 'out', [B]: 'home' });
    expect(att[`${addDays(START, 2)}:dinner`]).toEqual({ [A]: 'home', [B]: 'home' });
    expect(Object.keys(att)).toHaveLength(14);
  });

  it('contextDrift: only cells from today on, by keys or eaters', () => {
    const { household } = build();
    expect(contextDrift(household, household.days, START)).toBe(false);
    const changed: DayContext[] = household.days.map((d, i) =>
      i === 0 ? { ...d, meals: { ...d.meals, dinner: { ...d.meals.dinner, diners: [A] } } } : d,
    );
    expect(contextDrift(household, changed, START)).toBe(true);
    expect(contextDrift(household, changed, addDays(START, 1))).toBe(false);
    const minutes = household.days.map((d) => ({
      ...d,
      meals: { ...d.meals, lunch: { ...d.meals.lunch, minutes: 5 } },
    }));
    expect(contextDrift(household, minutes, START)).toBe(false);
  });

  it('a plan eater with rules stays an Eater with rules (AC3)', () => {
    expect(eater(A, { rules: PLAN }).rules).toEqual(defaultEater(A, PLAN).rules);
  });
});
