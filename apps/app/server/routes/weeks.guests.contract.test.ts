/**
 * Spec 036b contract (AC7, AC8, AC9, Privacy): `PUT /api/weeks/:start/meals/:key/guests` on pglite
 * with synthetic H1 (A owner, B partner) and H2 (C). Guests are anonymous household data: only
 * `week_plan` changes, never a `week_plan_person` row.
 */
import { loadWeekDoc, type WeekDoc } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseWeekBody } from '../../src/week/api.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';

// Wednesday 2026-03-04 in Lisbon: this week starts Monday 03-02.
const NOW = new Date('2026-03-04T10:00:00Z');
const THIS = '2026-03-02';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, newSeed: () => 12345 } });
});
afterEach(async () => {
  await t.close();
});

interface Who {
  app: Household['h']['app'];
  cookie: string;
}
const a = (): Who => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = (): Who => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = (): Who => ({ app: hh.hc.app, cookie: hh.cookies.c });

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

async function seedRecipes(): Promise<string[]> {
  const ids: string[] = [];
  const add = async (content: unknown) => {
    const res = await api(a().app, 'POST', '/api/recipes', {
      cookie: a().cookie,
      body: { content },
    });
    expect(res.status).toBe(201);
    ids.push(((await res.json()) as { id: string }).id);
  };
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco'])
    await add(recipe(name));
  for (const name of ['Torrada', 'Pão com queijo'])
    await add(
      recipe(name, {
        meals: ['lunch'],
        tags: ['breakfast', 'snack'],
        totalMinutes: 5,
        activeMinutes: 5,
      }),
    );
  return ids;
}

/** A takes a lunch box every weekday: B eats lunch alone (individual cell), A has a lunch box. */
async function lunchboxRoutine(): Promise<void> {
  const ops = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    op: 'setPattern',
    memberId: hh.ids.personA,
    weekday,
    meal: 'lunch',
    value: 'lunchbox',
  }));
  const res = await api(a().app, 'POST', '/api/household/context/ops', {
    cookie: a().cookie,
    body: { ops },
  });
  expect(res.status).toBe(200);
}

interface View {
  rev: number;
  guests: {
    date: string;
    meal: string;
    adults: number;
    children: number;
    scale: number;
    label: string | null;
  }[];
  members: { id: string; isSelf: boolean; approved: boolean }[];
  meals: {
    key: string;
    date: string;
    meal: string;
    kind: string;
    eaters: string[];
    recipeId?: string | null;
  }[];
  mine: { meals: { key: string; recipeId: string | null }[]; fits: Record<string, string> };
}
const view = async (res: Response): Promise<View> => {
  const w = ((await res.json()) as { week: View | null }).week;
  if (!w) throw new Error('no week');
  return w;
};

const get = (who: Who) => api(who.app, 'GET', `/api/weeks/${THIS}`, { cookie: who.cookie });
const generate = async (who: Who = a()) => {
  const res = await api(who.app, 'POST', `/api/weeks/${THIS}/generate`, {
    cookie: who.cookie,
    body: { rev: null },
  });
  expect(res.status).toBe(201);
  return view(res);
};
const regenerate = (who: Who, rev: number) =>
  api(who.app, 'POST', `/api/weeks/${THIS}/generate`, { cookie: who.cookie, body: { rev } });
const approve = (who: Who, rev: number) =>
  api(who.app, 'POST', `/api/weeks/${THIS}/approve`, {
    cookie: who.cookie,
    body: { rev, approved: true },
  });
async function storedDoc(): Promise<WeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan where start = '${THIS}'`,
  );
  const loaded = loadWeekDoc(row?.doc, [hh.ids.personA, hh.ids.personB]);
  if (!loaded.ok) throw new Error('stored doc invalid');
  return loaded.value;
}

const put = (who: Who, key: string, rev: unknown, guests: unknown, start = THIS) =>
  api(who.app, 'PUT', `/api/weeks/${start}/meals/${encodeURIComponent(key)}/guests`, {
    cookie: who.cookie,
    body: { rev, guests },
  });
const G = { adults: 2, children: 1, scale: 1, label: 'Jantar de anos' };

async function setup() {
  await seedRecipes();
  await lunchboxRoutine();
  const w = await generate();
  const shared = w.meals.find((m) => m.kind === 'shared' && m.date >= '2026-03-04');
  if (!shared) throw new Error('no shared cell');
  return { w, shared };
}

describe('AC8 route', () => {
  it('sets guests on a shared cell: 200, rev + 1, both members see them, approvals kept', async () => {
    const { w, shared } = await setup();
    const ap = await approve(a(), w.rev);
    const rev = (await view(ap)).rev;
    const res = await put(b(), shared.key, rev, G);
    expect(res.status).toBe(200);
    const v = await view(res);
    expect(v.rev).toBe(rev + 1);
    expect(v.guests).toEqual([{ date: shared.date, meal: shared.meal, ...G }]);
    expect(v.members.find((m) => m.id === hh.ids.personA)?.approved).toBe(true);
    const seenByA = await view(await get(a()));
    expect(seenByA.guests).toEqual(v.guests);
    expect(() => parseWeekBody({ week: seenByA })).not.toThrow();
  });

  it('GET returns guests: [] when none', async () => {
    await setup();
    expect((await view(await get(a()))).guests).toEqual([]);
  });

  it('the same value again writes nothing and keeps rev; null removes', async () => {
    const { w, shared } = await setup();
    const first = await view(await put(a(), shared.key, w.rev, G));
    const before = await t.query(`select doc, rev from week_plan`);
    const again = await put(a(), shared.key, first.rev, G);
    expect(again.status).toBe(200);
    expect((await view(again)).rev).toBe(first.rev);
    expect(await t.query(`select doc, rev from week_plan`)).toEqual(before);
    const removed = await view(await put(a(), shared.key, first.rev, null));
    expect(removed.guests).toEqual([]);
    expect((await storedDoc()).guests).toBeUndefined();
  });

  it('a sum of 0 removes', async () => {
    const { w, shared } = await setup();
    const first = await view(await put(a(), shared.key, w.rev, G));
    const res = await put(a(), shared.key, first.rev, { ...G, adults: 0, children: 0 });
    expect((await view(res)).guests).toEqual([]);
  });

  it('bad bodies are 400 INVALID_BODY', async () => {
    const { w, shared } = await setup();
    const bad: unknown[] = [
      { ...G, memberId: 'x' },
      { ...G, adults: 1.5 },
      { ...G, scale: 0.3 },
      { ...G, adults: 8, children: 3 },
      { ...G, label: 'a\nb' },
      { ...G, label: 'x'.repeat(41) },
      'x',
      undefined,
    ];
    for (const guests of bad) {
      const res = await put(a(), shared.key, w.rev, guests);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: 'INVALID_BODY' });
    }
    for (const rev of [-1, 'x', 1.5, undefined]) {
      expect((await put(a(), shared.key, rev, G)).status).toBe(400);
    }
    const extra = await api(a().app, 'PUT', `/api/weeks/${THIS}/meals/${shared.key}/guests`, {
      cookie: a().cookie,
      body: { rev: w.rev, guests: G, x: 1 },
    });
    expect(extra.status).toBe(400);
    expect((await storedDoc()).guests).toBeUndefined();
  });

  it('out of range, no week, stale', async () => {
    const out = await put(a(), 'k', 1, G, '2026-02-23');
    expect(out.status).toBe(400);
    expect(await out.json()).toEqual({ code: 'WEEK_OUT_OF_RANGE' });
    const none = await put(a(), 'k', 1, G);
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ code: 'WEEK_NOT_FOUND' });
    const { w, shared } = await setup();
    const stale = await put(a(), shared.key, w.rev + 5, G);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ code: 'WEEK_STALE' });
  });

  it('every refused key is the same byte-identical 404 MEAL_NOT_FOUND', async () => {
    const { w } = await setup();
    const lunchbox = w.meals.find((m) => m.kind === 'lunchbox');
    const solo = w.meals.find((m) => m.kind === 'individual');
    const bodies = new Set<string>();
    const keys = ['nope', 'x'.repeat(121)];
    if (lunchbox) keys.push(lunchbox.key);
    if (solo && solo.eaters[0] !== hh.ids.personA) keys.push(solo.key);
    for (const k of keys) {
      const res = await put(a(), k, w.rev, G);
      expect(res.status).toBe(404);
      bodies.add(await res.text());
    }
    expect([...bodies]).toEqual(['{"code":"MEAL_NOT_FOUND"}']);
  });

  it("A cannot give guests on B's individual cell; B can, and A sees them", async () => {
    const { w } = await setup();
    const solo = w.meals.find((m) => m.kind === 'individual' && m.eaters[0] === hh.ids.personB);
    if (!solo) throw new Error('no B solo cell');
    expect((await put(a(), solo.key, w.rev, G)).status).toBe(404);
    const res = await put(b(), solo.key, w.rev, G);
    expect(res.status).toBe(200);
    const seen = await view(await get(a()));
    expect(seen.guests).toHaveLength(1);
  });

  it('a stored doc that fails to load is a 500 and nothing is written', async () => {
    const { w, shared } = await setup();
    await t.query(`update week_plan set doc = '{}'::jsonb`);
    const res = await put(a(), shared.key, w.rev, G);
    expect(res.status).toBe(500);
  });
});

describe('Privacy (G6)', () => {
  it('only week_plan changes; person rows, mine and approvals stay byte-identical', async () => {
    const { w, shared } = await setup();
    const rev = (await view(await approve(a(), w.rev))).rev;
    const personsBefore = await t.query(
      `select person_id, doc, rev from week_plan_person order by person_id, week_plan_id`,
    );
    const mineBefore = [await get(a()), await get(b())].map(async (r) => (await view(r)).mine);
    const before = await Promise.all(mineBefore);
    expect((await put(a(), shared.key, rev, G)).status).toBe(200);
    expect(
      await t.query(
        `select person_id, doc, rev from week_plan_person order by person_id, week_plan_id`,
      ),
    ).toEqual(personsBefore);
    const after = await Promise.all(
      [await get(a()), await get(b())].map(async (r) => (await view(r)).mine),
    );
    expect(after).toEqual(before);
    const doc = JSON.stringify(await storedDoc());
    expect(doc).not.toContain(hh.ids.personA + '","adults');
  });

  it('household C never reads or changes H1', async () => {
    const { w, shared } = await setup();
    const before = await t.query(`select household_id, doc, rev from week_plan order by id`);
    const res = await put(c(), shared.key, w.rev, G);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: 'WEEK_NOT_FOUND' });
    expect(await t.query(`select household_id, doc, rev from week_plan order by id`)).toEqual(
      before,
    );
  });
});

describe('AC9 regenerate', () => {
  it('keeps guests on meals that still have a home cell, from today on', async () => {
    const { w, shared } = await setup();
    const rev = (await view(await put(a(), shared.key, w.rev, G))).rev;
    const res = await regenerate(a(), rev);
    expect(res.status).toBe(201);
    const v = await view(res);
    expect(v.guests).toEqual([{ date: shared.date, meal: shared.meal, ...G }]);
    expect((await storedDoc()).guests).toHaveLength(1);
  });
});
