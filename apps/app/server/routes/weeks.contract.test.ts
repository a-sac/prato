/**
 * Spec 033b contract: `/api/weeks/:start` (get, generate, approve) on pglite with synthetic H1
 * (A owner, B partner) and H2 (C). Covers AC1–AC7: range, no recipes, determinism, past days,
 * plans, the gate, CAS, approval, the per-viewer view and the privacy boundary (twin runs, H2).
 */
import { loadPersonWeekDoc, loadWeekDoc, type PersonWeekDoc, type WeekDoc } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseWeekBody } from '../../src/week/api.ts';
import {
  markStrings,
  SYNTHETIC_PLAN,
} from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { scopedDb } from '../db/scoped.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';

// Wednesday 2026-03-04 in Lisbon: this week starts Monday 03-02, next week 03-09.
const NOW = new Date('2026-03-04T10:00:00Z');
const TODAY = '2026-03-04';
const THIS = '2026-03-02';
const NEXT = '2026-03-09';
const MARK = '§';

// AC4: lets one test force the write gate to fail without touching the real planner.
const gate = vi.hoisted(() => ({ fail: false }));
vi.mock('@prato/domain', async (importOriginal) => {
  const m = await importOriginal<typeof import('@prato/domain')>();
  return {
    ...m,
    isWeekValid: (r: Parameters<typeof m.isWeekValid>[0]) => !gate.fail && m.isWeekValid(r),
  };
});

let t: TestDb;
let hh: Household;
let seed = 12345;

beforeEach(async () => {
  t = await createTestDb();
  seed = 12345;
  // No bank ideas here: the committed bank (027f default) is covered in weeks.bank.contract.test.ts.
  hh = await seedLinkedHouseholds(t.db, {
    app: { clock: () => NOW, newSeed: () => seed, weekBank: () => new Map() },
  });
});
afterEach(async () => {
  gate.fail = false;
  vi.restoreAllMocks();
  await t.close();
});

interface Who {
  app: Household['h']['app'];
  cookie: string;
}
const a = (): Who => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = (): Who => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = (): Who => ({ app: hh.hc.app, cookie: hh.cookies.c });

interface Body {
  week: {
    start: string;
    rev: number;
    status: string;
    members: { id: string; displayName: string; isSelf: boolean; approved: boolean }[];
    listReady: boolean;
    drift: boolean;
    relaxed: boolean;
    recipes: Record<string, { name: string; totalMinutes: number }>;
    meals: {
      key: string;
      date: string;
      kind: string;
      eaters: string[];
      recipeId?: string | null;
      unfilled?: string;
    }[];
    mine: {
      meals: { key: string; date: string; slot: string; recipeId: string | null }[];
      servings: { mealKey: string; memberId: string; scale: number }[];
    };
  } | null;
}

function recipe(name: string, over: Record<string, unknown> = {}) {
  return {
    v: 1,
    name,
    servings: 2,
    meals: ['lunch', 'dinner'],
    totalMinutes: 20,
    activeMinutes: 10,
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags: ['rice', 'packable'],
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
    steps: ['Aquecer o arroz.'],
    ...over,
  };
}

async function seedRecipes(who: Who = a()): Promise<void> {
  const names = ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'];
  for (const name of names) {
    const res = await api(who.app, 'POST', '/api/recipes', {
      cookie: who.cookie,
      body: { content: recipe(name) },
    });
    expect(res.status).toBe(201);
  }
  const res = await api(who.app, 'POST', '/api/recipes', {
    cookie: who.cookie,
    body: { content: recipe('Torrada', { meals: ['lunch'], tags: ['breakfast', 'snack'] }) },
  });
  expect(res.status).toBe(201);
}

const get = (who: Who, start = THIS) =>
  api(who.app, 'GET', `/api/weeks/${start}`, { cookie: who.cookie });
const generate = (who: Who, rev: number | null, start = THIS) =>
  api(who.app, 'POST', `/api/weeks/${start}/generate`, { cookie: who.cookie, body: { rev } });
const approve = (who: Who, rev: number, approved = true, start = THIS) =>
  api(who.app, 'POST', `/api/weeks/${start}/approve`, {
    cookie: who.cookie,
    body: { rev, approved },
  });
const json = async (res: Response) => (await res.json()) as Body;
const week = async (res: Response) => {
  const w = (await json(res)).week;
  if (!w) throw new Error('no week');
  return w;
};

async function generated(who: Who = a(), start = THIS) {
  const res = await generate(who, null, start);
  expect(res.status).toBe(201);
  return week(res);
}

interface Rows {
  plans: { id: string; household_id: string; start: string; doc: unknown; rev: number }[];
  persons: { person_id: string; week_plan_id: string; doc: unknown; rev: number }[];
}
async function rows(): Promise<Rows> {
  return {
    plans: await t.query(
      `select id, household_id, start::text as start, doc, rev from week_plan order by id`,
    ),
    persons: await t.query(
      `select person_id, week_plan_id, doc, rev from week_plan_person order by person_id`,
    ),
  };
}
async function storedDoc(start = THIS): Promise<WeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan where household_id = '${hh.ids.h1}' and start = '${start}'`,
  );
  const loaded = loadWeekDoc(row?.doc, [hh.ids.personA, hh.ids.personB]);
  if (!loaded.ok) throw new Error('stored doc invalid');
  return loaded.value;
}
async function storedPerson(personId: string, start = THIS): Promise<PersonWeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select p.doc from week_plan_person p join week_plan w on w.id = p.week_plan_id
     where p.person_id = '${personId}' and w.start = '${start}'`,
  );
  const loaded = loadPersonWeekDoc(row?.doc, personId, start);
  if (!loaded.ok) throw new Error('stored person doc invalid');
  return loaded.value;
}

describe('AC1 generate and AC5 view', () => {
  it('GET answers { week: null } before any week, no-store', async () => {
    const res = await get(a());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ week: null });
  });

  it('only this or next Lisbon Monday: anything else is 400 WEEK_OUT_OF_RANGE', async () => {
    await seedRecipes();
    for (const start of ['2026-02-23', '2026-03-16', '2026-03-03', 'x', '2026-02-30']) {
      for (const res of [await get(a(), start), await generate(a(), null, start)]) {
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ code: 'WEEK_OUT_OF_RANGE' });
      }
    }
    expect((await rows()).plans).toEqual([]);
  });

  it('no usable recipe: 409 NO_RECIPES and no row written', async () => {
    const res = await generate(a(), null);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: 'NO_RECIPES' });
    expect(await rows()).toEqual({ plans: [], persons: [] });
  });

  it('rejects malformed bodies with 400 INVALID_BODY', async () => {
    await seedRecipes();
    for (const body of [{}, { rev: -1 }, { rev: '0' }, { rev: null, x: 1 }, [], { rev: 1.5 }]) {
      const res = await api(a().app, 'POST', `/api/weeks/${THIS}/generate`, {
        cookie: a().cookie,
        body,
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: 'INVALID_BODY' });
    }
    for (const body of [{ rev: 1 }, { rev: 1, approved: 'yes' }, { approved: true }]) {
      const res = await api(a().app, 'POST', `/api/weeks/${THIS}/approve`, {
        cookie: a().cookie,
        body,
      });
      expect(res.status).toBe(400);
    }
  });

  it("201 returns A's view of a proposta: every cell filled or unfilled, own personal slots", async () => {
    await seedRecipes();
    const res = await generate(a(), null);
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const w = await week(res);
    expect(Object.keys(w)).toEqual([
      'start',
      'rev',
      'status',
      'members',
      'listReady',
      'drift',
      'carryDrift',
      'relaxed',
      'recipes',
      'leftoverRhythm',
      'meals',
      'guests',
      'mine',
    ]);
    expect(w).toMatchObject({ start: THIS, rev: 1, status: 'proposta', listReady: false });
    expect(w.drift).toBe(false);
    expect(w.members).toEqual([
      { id: hh.ids.personA, displayName: 'Pessoa A', isSelf: true, approved: false },
      { id: hh.ids.personB, displayName: 'Pessoa B', isSelf: false, approved: false },
    ]);
    // Default routine: both home for lunch and dinner, one shared cell per meal from today.
    expect(w.meals).toHaveLength(5 * 2);
    for (const m of w.meals) {
      expect(m.date >= TODAY).toBe(true);
      expect(m.kind).toBe('shared');
      expect(m.recipeId !== null || m.unfilled !== undefined).toBe(true);
      if (m.recipeId) expect(w.recipes[m.recipeId]?.totalMinutes).toBe(20);
    }
    // No plan: breakfast + afternoon snack, only A's own, from today.
    expect(w.mine.meals.length).toBe(5 * 2);
    for (const m of w.mine.meals) {
      expect(m.key.endsWith(`:${hh.ids.personA}`)).toBe(true);
      expect(m.date >= TODAY).toBe(true);
      expect(['breakfast', 'afternoonSnack']).toContain(m.slot);
      if (m.recipeId) expect(w.recipes[m.recipeId]?.name).toBe('Torrada');
    }
    expect(w.mine.servings.length).toBeGreaterThan(0);
    for (const s of w.mine.servings)
      expect(s).toMatchObject({ memberId: hh.ids.personA, scale: 1 });
    // Both members' person rows were written; B's has only B's meals.
    const pb = await storedPerson(hh.ids.personB);
    expect(pb.meals.every((m) => m.key.endsWith(`:${hh.ids.personB}`))).toBe(true);
    expect((await rows()).persons).toHaveLength(2);
  });

  it('next week has every day; GET then returns the same view as generate', async () => {
    await seedRecipes();
    const w = await generated(a(), NEXT);
    expect(w.meals).toHaveLength(7 * 2);
    expect(await week(await get(a(), NEXT))).toEqual(w);
    expect((await json(await get(a(), THIS))).week).toBeNull();
  });
});

describe('AC5 drift', () => {
  const setAttendance = (date: string) =>
    api(a().app, 'POST', '/api/household/context/ops', {
      cookie: a().cookie,
      body: {
        ops: [
          {
            op: 'setAttendance',
            memberId: hh.ids.personB,
            from: date,
            meals: ['dinner'],
            value: 'out',
          },
        ],
      },
    });

  it('is true once the routine changes a cell from today on, for every viewer', async () => {
    await seedRecipes();
    await generated();
    expect((await setAttendance('2026-03-03')).status).toBe(200); // a past day: no drift
    expect((await week(await get(a()))).drift).toBe(false);
    expect((await setAttendance('2026-03-06')).status).toBe(200);
    expect((await week(await get(a()))).drift).toBe(true);
    expect((await week(await get(b()))).drift).toBe(true);
  });
});

describe('AC2 determinism', () => {
  it('a fixed seed gives a byte-identical stored doc, and the seed is stored', async () => {
    await seedRecipes();
    seed = 987654;
    await generated();
    const first = await rows();
    expect((await storedDoc()).seed).toBe(987654);
    const again = await generate(a(), 1);
    expect(again.status).toBe(201);
    const second = await rows();
    expect(second.plans.map((p) => JSON.stringify(p.doc))).toEqual(
      first.plans.map((p) => JSON.stringify(p.doc)),
    );
    expect(second.persons.map((p) => JSON.stringify(p.doc))).toEqual(
      first.persons.map((p) => JSON.stringify(p.doc)),
    );
  });

  it('days before today have no cells and no personal meals', async () => {
    await seedRecipes();
    await generated();
    const doc = await storedDoc();
    expect(doc.days).toHaveLength(7);
    expect(doc.meals.every((m) => m.date >= TODAY)).toBe(true);
    for (const id of [hh.ids.personA, hh.ids.personB])
      expect((await storedPerson(id)).meals.every((m) => m.date >= TODAY)).toBe(true);
  });
});

describe('AC4 CAS and the gate', () => {
  it('regenerate needs the current rev; a racing create is 409 WEEK_STALE', async () => {
    await seedRecipes();
    await generated();
    for (const rev of [null, 0, 2]) {
      const res = await generate(a(), rev);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ code: 'WEEK_STALE' });
    }
    const [x, y] = await Promise.all([generate(a(), 1), generate(b(), 1)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
  });

  it('two concurrent first generations: one 201, one 409', async () => {
    await seedRecipes();
    const [x, y] = await Promise.all([generate(a(), null), generate(b(), null)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    expect((await rows()).plans).toHaveLength(1);
  });

  it('regenerate replaces the meals of every member and clears approvals', async () => {
    await seedRecipes();
    await generated();
    await approve(a(), 1);
    seed = 1;
    const res = await generate(b(), 2);
    expect(res.status).toBe(201);
    const w = await week(res);
    expect(w.rev).toBe(3);
    expect(w.members.map((m) => m.approved)).toEqual([false, false]);
    expect((await storedDoc()).seed).toBe(1);
    expect((await rows()).persons).toHaveLength(2);
  });

  it('a stored doc that fails to load is a 500 logged as codes, and is not overwritten', async () => {
    await seedRecipes();
    await generated();
    await t.query(`update week_plan set doc = '{"v": 2, "secret": "Pessoa B"}'`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const res of [await get(a()), await approve(a(), 1)]) {
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal' });
    }
    const lines = err.mock.calls.map((x) => String(x[0]));
    expect(lines.every((l) => l.startsWith('week_doc_invalid'))).toBe(true);
    expect(lines.join()).not.toContain('Pessoa');
    const [row] = await t.query<{ doc: unknown }>(`select doc from week_plan`);
    expect(row?.doc).toEqual({ v: 2, secret: 'Pessoa B' });
  });

  it('an explicit regenerate with rev null recovers an unreadable household doc; a readable one stays stale', async () => {
    await seedRecipes();
    await generated();
    await t.query(`update week_plan set doc = '{"v": 2, "secret": "Pessoa B"}'`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await get(a())).status).toBe(500);
    for (const rev of [0, 2]) expect((await generate(a(), rev)).status).toBe(409);
    const res = await generate(a(), null);
    expect(res.status).toBe(201);
    expect((await week(res)).rev).toBe(2);
    expect((await get(a())).status).toBe(200);
    expect((await get(b())).status).toBe(200);
    expect((await storedDoc()).start).toBe(THIS);
    const again = await generate(a(), null);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ code: 'WEEK_STALE' });
    const lines = err.mock.calls.map((x) => String(x[0]));
    expect(lines.every((l) => l.startsWith('week_doc_invalid'))).toBe(true);
    expect(lines.join()).not.toContain('Pessoa');
  });

  it('an unreadable own person doc: approve is a 500 with nothing written; rev null regenerates', async () => {
    await seedRecipes();
    await generated();
    await t.query(
      `update week_plan_person set doc = '{"v": 2, "secret": "Pessoa A"}'
       where person_id = '${hh.ids.personA}'`,
    );
    const before = await rows();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await approve(a(), 1)).status).toBe(500);
    expect(await rows()).toEqual(before);
    // B can still read and approve at rev 1: A's failed approval moved nothing.
    expect((await approve(b(), 1)).status).toBe(200);
    const res = await generate(a(), null);
    expect(res.status).toBe(201);
    expect((await week(res)).rev).toBe(3);
    expect((await get(a())).status).toBe(200);
  });

  it('a generated week that fails the gate is a 500 logged without ids, and writes no row', async () => {
    await seedRecipes();
    gate.fail = true;
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await generate(a(), null);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal' });
    expect(err.mock.calls.map((x) => x.map(String))).toEqual([['week_generate_invalid']]);
    expect(await rows()).toEqual({ plans: [], persons: [] });
  });

  it('regenerate recovers a stored person doc that fails to load (any member)', async () => {
    await seedRecipes();
    await generated();
    await t.query(
      `update week_plan_person set doc = '{"v": 2, "secret": "Pessoa B"}'
       where person_id = '${hh.ids.personB}'`,
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await get(b())).status).toBe(500);
    const res = await generate(a(), 1);
    expect(res.status).toBe(201);
    expect((await week(res)).rev).toBe(2);
    const pb = await storedPerson(hh.ids.personB);
    expect(pb.meals.every((m) => m.key.endsWith(`:${hh.ids.personB}`))).toBe(true);
    expect((await get(b())).status).toBe(200);
  });
});

describe('AC7 approval', () => {
  it('approve sets only the caller; aprovada once all approved, then it stays', async () => {
    await seedRecipes();
    await generated();
    let w = await week(await approve(a(), 1));
    expect(w).toMatchObject({ rev: 2, status: 'proposta', listReady: false });
    expect(w.members.map((m) => m.approved)).toEqual([true, false]);
    const stale = await approve(b(), 1);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ code: 'WEEK_STALE' });
    w = await week(await approve(b(), 2));
    expect(w).toMatchObject({ rev: 3, status: 'aprovada', listReady: true });
    expect(w.members.find((m) => m.isSelf)?.id).toBe(hh.ids.personB);
    w = await week(await approve(a(), 3, false));
    expect(w).toMatchObject({ status: 'aprovada', listReady: true });
    expect(w.members.map((m) => m.approved)).toEqual([false, true]);
  });

  it('approve without a week is 404 WEEK_NOT_FOUND', async () => {
    const res = await approve(a(), 0);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: 'WEEK_NOT_FOUND' });
  });
});

describe('AC3 plans and AC6 privacy', () => {
  it("B's responses never carry A's personal meals or servings; A's person doc does not reach B", async () => {
    await seedRecipes();
    await generated();
    const bText = await (await get(b())).text();
    const bWeek = (JSON.parse(bText) as Body).week;
    expect(bWeek?.mine.meals.every((m) => m.key.endsWith(`:${hh.ids.personB}`))).toBe(true);
    expect(bWeek?.mine.servings.every((s) => s.memberId === hh.ids.personB)).toBe(true);
    expect(bText).not.toContain(`:${hh.ids.personA}"`);

    // Twin run: change A's person row (same shared doc); B's bytes stay identical.
    await t.query(
      `update week_plan_person set doc = '{"v":1,"meals":[],"servings":[],"ruleShort":["${MARK}x"]}', rev = 7
       where person_id = '${hh.ids.personA}'`,
    );
    expect(await (await get(b())).text()).toBe(bText);
    const aWeek = await week(await get(a()));
    expect(aWeek.mine.meals).toEqual([]);
  });

  it("B's usual portion changes only B's servings; A's response bytes do not change", async () => {
    await seedRecipes();
    await generated();
    const before = await (await get(a())).text();
    await t.query(`update person set portion_scale = 2 where id = '${hh.ids.personB}'`);
    expect((await generate(a(), 1)).status).toBe(201);
    const after = await (await get(a())).text();
    expect(after.replace('"rev":2', '"rev":1')).toBe(before);
    const doc = await storedDoc();
    for (const s of doc.servings) expect(s.scale).toBe(s.memberId === hh.ids.personB ? 2 : 1);
    const bWeek = await week(await get(b()));
    expect(bWeek.mine.servings.every((s) => s.scale === 2)).toBe(true);
    const pb = await storedPerson(hh.ids.personB);
    expect(pb.meals.some((m) => m.recipeId !== null)).toBe(true);
    for (const m of pb.meals) if (m.recipeId !== null) expect(m.scale).toBe(2);
    for (const m of (await storedPerson(hh.ids.personA)).meals)
      if (m.recipeId !== null) expect(m.scale).toBe(1);
  });

  it('an active plan for A is used for A only; plan text never reaches the stored household doc or B', async () => {
    await seedRecipes();
    // No-plan baseline with the same seed.
    await generated();
    const baseline = (await storedDoc()).servings.filter((x) => x.memberId === hh.ids.personA);
    const baselineA = await storedPerson(hh.ids.personA);
    const baselineB = await storedPerson(hh.ids.personB);
    expect(baselineA.servings).toEqual([]);
    const sdbA = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    await seedActivePlan(sdbA, markStrings(SYNTHETIC_PLAN, MARK, false), '2026-02-01');
    const constraints = await sdbA.weekPlanning.constraints();
    expect(constraints.eaters.map((e) => e.rules === null)).toEqual([false, true]);
    expect(() => JSON.stringify(constraints)).toThrow();
    const res = await generate(a(), 1);
    expect(res.status).toBe(201);
    // A's plan reaches A's own person doc and A's household servings.
    const pa = await storedPerson(hh.ids.personA);
    expect(pa.servings.length).toBeGreaterThan(0);
    const slots = (d: PersonWeekDoc) => [...new Set(d.meals.map((m) => m.slot))].sort();
    expect(slots(pa)).not.toEqual(slots(baselineA)); // plan slots, not the no-plan defaults
    // This plan names no catalog food, so A's household servings carry no component (031).
    const withPlan = (await storedDoc()).servings.filter((x) => x.memberId === hh.ids.personA);
    expect(withPlan).toEqual(baseline);
    const [row] = await t.query<{ doc: unknown }>(`select doc from week_plan`);
    expect(JSON.stringify(row?.doc)).not.toContain(MARK);
    const bText = await (await get(b())).text();
    expect(bText).not.toContain(MARK);
    expect(bText).not.toContain('ruleShort');
    // B's own no-plan servings and slots are unchanged by A's plan.
    const pb = await storedPerson(hh.ids.personB);
    expect(pb.servings).toEqual([]);
    expect(pb.ruleShort).toEqual([]);
    expect(pb).toEqual(baselineB);
  });

  it("A's plan adds catalog components to A's household servings only; a non-catalog foodId never appears", async () => {
    await seedRecipes();
    const OUTSIDE = 'fora-do-catalogo-x';
    const plan = {
      ...SYNTHETIC_PLAN,
      // Each group: a non-catalog id first, then a catalog food (the usable one).
      groups: SYNTHETIC_PLAN.groups.map((g) => ({
        ...g,
        equivalents: [
          { food: 'Fora', grams: 100, foodId: OUTSIDE },
          g.id === 'cereais'
            ? { food: 'Arroz', grams: 110, foodId: 'arroz-cozido' }
            : { food: 'Frango', grams: 120, foodId: 'peito-de-frango-grelhado' },
        ],
      })),
    };
    const sdbA = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    await seedActivePlan(sdbA, plan, '2026-02-01');
    await generated();
    const doc = await storedDoc();
    expect(doc.servings.length).toBeGreaterThan(0);
    for (const x of doc.servings) {
      expect(x.components.map((k) => k.foodId)).not.toContain(OUTSIDE);
      if (x.memberId === hh.ids.personB) expect(x.components).toEqual([]);
    }
    const aFoods = doc.servings
      .filter((x) => x.memberId === hh.ids.personA)
      .flatMap((x) => x.components.map((k) => k.foodId));
    expect(aFoods).toContain('peito-de-frango-grelhado');
    expect(JSON.stringify(doc)).not.toContain(OUTSIDE);
  });

  it("the previous stored week's shared dishes are recent input and change the draft (AC3)", async () => {
    await seedRecipes();
    seed = 4242;
    const alone = await generated(a(), NEXT);
    const aloneDoc = await storedDoc(NEXT);
    await generated(a(), THIS);
    const res = await generate(a(), alone.rev, NEXT);
    expect(res.status).toBe(201);
    const withRecent = await storedDoc(NEXT);
    expect(withRecent.seed).toBe(aloneDoc.seed);
    expect(withRecent.meals).not.toEqual(aloneDoc.meals);
  });

  it("the 033c client's strict parser accepts every real response body", async () => {
    await seedRecipes();
    expect(parseWeekBody(await (await get(a())).json())).toBeNull();
    const gen = await generate(a(), null);
    expect(gen.status).toBe(201);
    const fromGenerate = parseWeekBody(await gen.json());
    expect(fromGenerate).toMatchObject({ start: THIS, rev: 1, status: 'proposta' });
    const fromGetB = parseWeekBody(await (await get(b())).json());
    expect(fromGetB?.members.find((m) => m.isSelf)?.id).toBe(hh.ids.personB);
    const fromApprove = parseWeekBody(await (await approve(a(), 1)).json());
    expect(fromApprove?.members.map((m) => m.approved)).toEqual([true, false]);
    expect(fromGenerate?.meals.length).toBeGreaterThan(0);
    expect(fromGenerate?.mine.meals.length).toBeGreaterThan(0);
  });

  it("B's individual cells reach A projected: no dish, and no recipe name, when B shares no meal names", async () => {
    await seedRecipes();
    const out = await api(a().app, 'POST', '/api/household/context/ops', {
      cookie: a().cookie,
      body: {
        ops: [
          {
            op: 'setAttendance',
            memberId: hh.ids.personA,
            from: NEXT,
            to: '2026-03-15',
            meals: ['lunch', 'dinner'],
            value: 'out',
          },
        ],
      },
    });
    expect(out.status).toBe(200);
    const off = await api(b().app, 'PATCH', '/api/me/sharing', {
      cookie: b().cookie,
      body: { personalMeals: false },
    });
    expect(off.status).toBe(200);
    const bWeek = await generated(b(), NEXT);
    expect(bWeek.meals.every((m) => m.kind === 'individual' && m.recipeId !== undefined)).toBe(
      true,
    );
    const aWeek = await week(await get(a(), NEXT));
    expect(aWeek.meals).toHaveLength(14);
    for (const m of aWeek.meals) {
      expect(m.eaters).toEqual([hh.ids.personB]);
      expect(m).not.toHaveProperty('recipeId');
      expect(m).not.toHaveProperty('why');
    }
    // Only A's own breakfast and snack recipes are named, never B's dishes.
    const own = new Set(aWeek.mine.meals.flatMap((m) => (m.recipeId ? [m.recipeId] : [])));
    expect(Object.keys(aWeek.recipes).sort()).toEqual([...own].sort());
    expect(Object.values(aWeek.recipes).map((r) => r.name)).not.toContain('Arroz um');
    expect(aWeek.mine.servings).toEqual([]);
  });

  it("B's individual and lunch box cells reach A with the dish when B shares meal names (default)", async () => {
    await seedRecipes();
    const ops = async (who: Who, memberId: string, meals: string[], value: string) => {
      const res = await api(who.app, 'POST', '/api/household/context/ops', {
        cookie: who.cookie,
        body: {
          ops: [{ op: 'setAttendance', memberId, from: NEXT, to: '2026-03-15', meals, value }],
        },
      });
      expect(res.status).toBe(200);
    };
    await ops(a(), hh.ids.personA, ['lunch', 'dinner'], 'out');
    await ops(b(), hh.ids.personB, ['lunch'], 'lunchbox');
    await generated(b(), NEXT);
    const doc = await storedDoc(NEXT);
    const aText = await (await get(a(), NEXT)).text();
    const aWeek = (JSON.parse(aText) as Body).week;
    if (!aWeek) throw new Error('no week');
    expect(aWeek.meals).toHaveLength(14);
    expect(new Set(aWeek.meals.map((m) => m.kind))).toEqual(new Set(['individual', 'lunchbox']));
    for (const m of aWeek.meals) {
      expect(m.eaters).toEqual([hh.ids.personB]);
      const stored = doc.meals.find((x) => x.key === m.key);
      expect(m).toMatchObject({
        recipeId: stored?.recipeId,
        why: stored?.why,
        cooksFor: stored?.cooksFor,
      });
      if (m.recipeId) expect(aWeek.recipes[m.recipeId]).toBeDefined();
    }
    expect(aWeek.meals.some((m) => m.kind === 'lunchbox' && typeof m.recipeId === 'string')).toBe(
      true,
    );
    // `recipes` names exactly B's visible dishes plus A's own personal meals.
    const visible = [
      ...aWeek.meals.flatMap((m) => (m.recipeId ? [m.recipeId] : [])),
      ...aWeek.mine.meals.flatMap((m) => (m.recipeId ? [m.recipeId] : [])),
    ];
    expect(Object.keys(aWeek.recipes).sort()).toEqual([...new Set(visible)].sort());
    // A eats no household meal this week; B's servings never reach A.
    expect(aWeek.mine.servings).toEqual([]);
    expect(doc.servings.some((x) => x.memberId === hh.ids.personB)).toBe(true);
    expect(aWeek.mine.meals.every((m) => m.key.endsWith(`:${hh.ids.personA}`))).toBe(true);
    expect(aText).not.toContain('servings":[{');
    expect(aText).not.toContain('mealKey');
  });

  it('sick and freeMeal never change a stored or returned week', async () => {
    await seedRecipes();
    await generated();
    const before = await rows();
    const bBefore = await (await get(b())).text();
    const aBefore = await (await get(a())).text();
    const ops = await api(a().app, 'POST', '/api/me/context/ops', {
      cookie: a().cookie,
      body: {
        ops: [
          { op: 'putPrivateMode', mode: { kind: 'sick', from: TODAY, to: '2026-03-08' } },
          { op: 'putPrivateMode', mode: { kind: 'freeMeal', date: TODAY, meal: 'dinner' } },
        ],
      },
    });
    expect(ops.status).toBe(200);
    expect(await rows()).toEqual(before);
    expect(await (await get(b())).text()).toBe(bBefore);
    expect(await (await get(a())).text()).toBe(aBefore);
  });

  it('C (H2) only reads or writes H2 rows; routes take no household or person id', async () => {
    await seedRecipes();
    await generated();
    const before = await rows();
    expect(await json(await get(c()))).toEqual({ week: null });
    expect((await generate(c(), null)).status).toBe(409); // H2 has no recipes
    expect((await approve(c(), 1)).status).toBe(404);
    // A forged id in the path or body is not a parameter: still C's own household.
    const forged = await api(c().app, 'POST', `/api/weeks/${THIS}/approve`, {
      cookie: c().cookie,
      body: { rev: 1, approved: true, householdId: hh.ids.h1 },
    });
    expect(forged.status).toBe(400);
    expect(await rows()).toEqual(before);
    await seedRecipes(c());
    expect((await generate(c(), null)).status).toBe(201);
    const after = await rows();
    expect(after.plans.filter((p) => p.household_id === hh.ids.h1)).toEqual(before.plans);
    expect(after.persons.filter((p) => p.person_id !== hh.ids.personC)).toEqual(before.persons);
  });

  it('saveGenerated refuses a person outside the household before any SQL', async () => {
    await seedRecipes();
    await generated();
    const before = await rows();
    const sdbC = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personC));
    const doc = { ...(await storedDoc()) };
    await expect(
      sdbC.weekPlanning.saveGenerated(THIS, null, doc, {
        [hh.ids.personA]: { v: 1, meals: [], servings: [], ruleShort: [] },
      }),
    ).rejects.toMatchObject({ name: 'ScopeViolation' });
    expect(await rows()).toEqual(before);
  });
});
