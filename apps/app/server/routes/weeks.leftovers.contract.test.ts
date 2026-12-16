/**
 * Spec 032c contract (AC8 and privacy) on pglite with synthetic H1 (A owner, B partner): generation
 * reads each member's "Como sobras reaquecidas" and snapshots it in their own person doc; edit gates
 * read the snapshot; a cook's swap moves its leftovers, a leftover's swap detaches it; `cooksFor` is
 * always derived (a tampered stored one is a 500); a hidden lunch box is cut from B's `cooksFor`.
 */
import {
  cooksForOf,
  loadPersonWeekDoc,
  loadWeekDoc,
  type PersonWeekDoc,
  type WeekDoc,
} from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';

// Wednesday 2026-03-04 in Lisbon: this week starts Monday 03-02.
const NOW = new Date('2026-03-04T10:00:00Z');
const THIS = '2026-03-02';
const WED_DINNER = '2026-03-04:dinner:shared:all';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, newSeed: () => 12345 } });
});
afterEach(async () => {
  await t.close();
});

type Who = 'a' | 'b';

const box = (date: string) => `${date}:lunch:lunchbox:${hh.ids.personA}`;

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

async function seedRecipes(): Promise<void> {
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco']) {
    const res = await api(hh.h.app, 'POST', '/api/recipes', {
      cookie: hh.cookies.a,
      body: { content: recipe(name) },
    });
    expect(res.status).toBe(201);
  }
}

/** A takes a lunch box every day: each one can reheat the previous shared dinner. */
async function lunchboxRoutine(): Promise<void> {
  const ops = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    op: 'setPattern',
    memberId: hh.ids.personA,
    weekday,
    meal: 'lunch',
    value: 'lunchbox',
  }));
  const res = await api(hh.h.app, 'POST', '/api/household/context/ops', {
    cookie: hh.cookies.a,
    body: { ops },
  });
  expect(res.status).toBe(200);
}

const setLeftovers = async (who: Who, eatsLeftovers: boolean) => {
  const res = await api(hh.h.app, 'PATCH', '/api/me/leftovers', {
    cookie: hh.cookies[who],
    body: { eatsLeftovers },
  });
  expect(res.status).toBe(200);
};

interface MealView {
  key: string;
  eaters: string[];
  recipeId?: string | null;
  leftoverOf?: string | null;
  cooksFor?: string[];
}
interface View {
  rev: number;
  meals: MealView[];
}
const viewOf = async (res: Response): Promise<View> => {
  const w = ((await res.json()) as { week: View | null }).week;
  if (!w) throw new Error('no week');
  return w;
};
const generate = async (who: Who = 'a', rev: number | null = null): Promise<View> => {
  const res = await api(hh.h.app, 'POST', `/api/weeks/${THIS}/generate`, {
    cookie: hh.cookies[who],
    body: { rev },
  });
  expect(res.status).toBe(201);
  return viewOf(res);
};
const get = (who: Who) => api(hh.h.app, 'GET', `/api/weeks/${THIS}`, { cookie: hh.cookies[who] });
async function optionIds(who: Who, key: string): Promise<string[]> {
  const res = await api(
    hh.h.app,
    'GET',
    `/api/weeks/${THIS}/meals/${encodeURIComponent(key)}/options`,
    { cookie: hh.cookies[who] },
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { options: { id: string }[] }).options.map((o) => o.id);
}
const patch = (who: Who, key: string, recipeId: string, rev: number) =>
  api(hh.h.app, 'PATCH', `/api/weeks/${THIS}/meals/${encodeURIComponent(key)}`, {
    cookie: hh.cookies[who],
    body: { recipeId, rev },
  });

const memberIds = () => [hh.ids.personA, hh.ids.personB];
async function storedDoc(): Promise<WeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan where start = '${THIS}'`,
  );
  const loaded = loadWeekDoc(row?.doc, memberIds());
  if (!loaded.ok) throw new Error('stored doc invalid');
  return loaded.value;
}
async function personDoc(id: string): Promise<PersonWeekDoc> {
  const [row] = await t.query<{ doc: unknown }>(
    `select doc from week_plan_person where person_id = '${id}'`,
  );
  const loaded = loadPersonWeekDoc(row?.doc, id, THIS);
  if (!loaded.ok) throw new Error('stored person doc invalid');
  return loaded.value;
}
const leftovers = (doc: WeekDoc) => doc.meals.filter((m) => m.leftoverOf !== null);
async function writeDoc(doc: WeekDoc): Promise<void> {
  await t.query(
    `update week_plan set doc = '${JSON.stringify(doc).replaceAll("'", "''")}' where start = '${THIS}'`,
  );
}

describe('AC8 generation and snapshot', () => {
  it('everyone accepting: lunch boxes reheat the previous dinner, cooksFor is derived, both docs snapshot true', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    await generate();
    const doc = await storedDoc();
    const thu = doc.meals.find((m) => m.key === box('2026-03-05'));
    expect(thu?.leftoverOf).toBe(WED_DINNER);
    expect(thu?.why).toContain('leftover');
    expect(thu?.recipeId).toBe(doc.meals.find((m) => m.key === WED_DINNER)?.recipeId);
    expect(doc.meals.map((m) => m.cooksFor)).toEqual(cooksForOf(doc.meals));
    expect((await personDoc(hh.ids.personA)).eatsLeftovers).toBe(true);
    expect((await personDoc(hh.ids.personB)).eatsLeftovers).toBe(true);
  });

  it('a member who declines is planned no leftover, and only their own doc says so', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    await setLeftovers('a', false);
    await generate('b');
    const doc = await storedDoc();
    for (const m of leftovers(doc)) expect(m.eaters).not.toContain(hh.ids.personA);
    expect(doc.meals.find((m) => m.key === box('2026-03-05'))?.leftoverOf).toBeNull();
    expect((await personDoc(hh.ids.personA)).eatsLeftovers).toBe(false);
    expect((await personDoc(hh.ids.personB)).eatsLeftovers).toBe(true);
    // The preference reaches no week body, A's or B's.
    for (const who of ['a', 'b'] as const)
      expect(JSON.stringify(await (await get(who)).json())).not.toContain('eatsLeftovers');
  });

  it('a change in Eu after generation never blocks an edit of the stored week (snapshot)', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    expect(leftovers(await storedDoc()).length).toBeGreaterThan(0);
    await setLeftovers('a', false);
    // B swaps the shared dinner A's Thursday lunch box reheats: A's later "no" does not block it.
    const [pick] = await optionIds('b', WED_DINNER);
    if (pick === undefined) throw new Error('no option');
    const res = await patch('b', WED_DINNER, pick, w.rev);
    expect(res.status).toBe(200);
    const doc = await storedDoc();
    expect(doc.meals.find((m) => m.key === box('2026-03-05'))).toMatchObject({
      recipeId: pick,
      leftoverOf: WED_DINNER,
    });
    // The snapshot stays as generated; the next generation reads the new value.
    expect((await personDoc(hh.ids.personA)).eatsLeftovers).toBe(true);
    await generate('a', w.rev + 1);
    expect((await personDoc(hh.ids.personA)).eatsLeftovers).toBe(false);
    for (const m of leftovers(await storedDoc())) expect(m.eaters).not.toContain(hh.ids.personA);
  });
});

describe('AC8 swap of cooks and leftovers', () => {
  it('swapping a cook moves its leftovers; the stored cooksFor is recomputed', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const before = await storedDoc();
    const group = before.meals.find((m) => m.key === WED_DINNER)?.cooksFor ?? [];
    expect(group.length).toBeGreaterThan(1);
    const [pick] = await optionIds('a', WED_DINNER);
    if (pick === undefined) throw new Error('no option');
    expect((await patch('a', WED_DINNER, pick, w.rev)).status).toBe(200);
    const doc = await storedDoc();
    for (const k of group) expect(doc.meals.find((m) => m.key === k)?.recipeId).toBe(pick);
    expect(doc.meals.find((m) => m.key === WED_DINNER)?.cooksFor).toEqual(group);
    expect(doc.meals.map((m) => m.cooksFor)).toEqual(cooksForOf(doc.meals));
  });

  it('swapping a leftover lunch box detaches it into a fresh cook', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const key = box('2026-03-05');
    const [pick] = await optionIds('a', key);
    if (pick === undefined) throw new Error('no option');
    const res = await patch('a', key, pick, w.rev);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { undo: boolean }).undo).toBe(false);
    const doc = await storedDoc();
    expect(doc.meals.find((m) => m.key === key)).toMatchObject({
      recipeId: pick,
      leftoverOf: null,
      cooksFor: [key],
    });
    expect(doc.meals.find((m) => m.key === WED_DINNER)?.cooksFor).not.toContain(key);
  });

  it('another cell’s swap keeps a stored leftover (the whole stored week is re-gated)', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const w = await generate();
    const other = '2026-03-06:dinner:shared:all';
    const keep = leftovers(await storedDoc()).filter(
      (m) => m.leftoverOf !== other && m.key !== other,
    );
    expect(keep.length).toBeGreaterThan(0);
    const [pick] = await optionIds('a', other);
    if (pick === undefined) throw new Error('no option');
    expect((await patch('a', other, pick, w.rev)).status).toBe(200);
    const doc = await storedDoc();
    for (const m of keep)
      expect(doc.meals.find((x) => x.key === m.key)).toMatchObject({
        leftoverOf: m.leftoverOf,
        recipeId: m.recipeId,
      });
  });
});

describe('AC8 cooksFor is never trusted', () => {
  it('a tampered stored cooksFor is a 500 week_doc_invalid, logged as codes only', async () => {
    await seedRecipes();
    await lunchboxRoutine();
    await generate();
    const doc = await storedDoc();
    await writeDoc({
      ...doc,
      meals: doc.meals.map((m) => (m.key === WED_DINNER ? { ...m, cooksFor: [WED_DINNER] } : m)),
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const who of ['a', 'b'] as const) {
      const res = await get(who);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal' });
    }
    const lines = err.mock.calls.map((x) => String(x[0]));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.startsWith('week_doc_invalid'))).toBe(true);
    expect(lines.join()).toContain('badKey');
  });
});

describe('privacy: per-viewer cooksFor', () => {
  it("with A's meal names off, B's cooksFor never names A's lunch boxes; A sees them", async () => {
    await seedRecipes();
    await lunchboxRoutine();
    const off = await api(hh.h.app, 'PATCH', '/api/me/sharing', {
      cookie: hh.cookies.a,
      body: { personalMeals: false },
    });
    expect(off.status).toBe(200);
    await generate();
    const boxes = (await storedDoc()).meals
      .filter((m) => m.kind === 'lunchbox' && m.leftoverOf !== null)
      .map((m) => m.key);
    expect(boxes.length).toBeGreaterThan(0);
    const bView = await viewOf(await get('b'));
    for (const m of bView.meals) for (const k of m.cooksFor ?? []) expect(boxes).not.toContain(k);
    const aView = await viewOf(await get('a'));
    expect(aView.meals.find((m) => m.key === WED_DINNER)?.cooksFor).toContain(box('2026-03-05'));
  });
});
