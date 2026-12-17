/**
 * Contract tests for `POST /api/shopping/:start/generate` and `weekChanged` (spec 042c, critical).
 * Synthetic data only: H1 = A (owner) + B (partner), H2 = C. Fixed clock: Wednesday 2026-12-02
 * (Lisbon), whose week starts on Monday 2026-11-30. Covers AC3 (generate, CAS, merge, recurring
 * only, bad stored docs), AC4 (`weekChanged`) and AC5 (privacy: personal meals, twin runs, owner
 * swap, private modes and sharing switches, H2 isolation, no ids in routes).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHOPPING_RATE_LIMIT } from '../db/mcp-principal.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { foodReference } from '../foods/catalog.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { prepareRecipe, type PreparedRecipe } from '../recipes/store.ts';

const NOW = new Date('2026-12-02T10:00:00Z');
const THIS = '2026-11-30';
const NEXT = '2026-12-07';
const MILK = 'food:leite-meio-gordo';
const RICE = 'food:arroz-cru';
const SECRET_RECIPE = 'Papas sintéticas privadas';
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let t: TestDb;
let hh: Household;
/** The injected recipe bank (027e); empty unless a test sets it after planning its week. */
let bank: ReadonlyMap<string, PreparedRecipe> = new Map();

beforeEach(async () => {
  t = await createTestDb();
  bank = new Map();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW, weekBank: () => bank } });
}, 120_000);
afterEach(async () => {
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

interface Item {
  id: string;
  start: string | null;
  key: string;
  name: string;
  qty: number | null;
  origins: string[];
  uses: string[];
  checked: boolean;
  atHome: boolean;
}
interface Body {
  weeks: {
    start: string;
    status: string;
    list: { rev: number; generatedAt: string; weekChanged: boolean } | null;
  }[];
  items: Item[];
  recipes: Record<string, string>;
}

const json = async (res: Response) => (await res.json()) as Body;
const get = (who: Who) => api(who.app, 'GET', '/api/shopping', { cookie: who.cookie });
const generate = (who: Who, rev: unknown, start = THIS) =>
  api(who.app, 'POST', `/api/shopping/${start}/generate`, {
    cookie: who.cookie,
    body: { rev },
  });
const ops = (who: Who, list: unknown[]) =>
  api(who.app, 'POST', '/api/shopping/ops', { cookie: who.cookie, body: { ops: list } });

function recipe(name: string, ingredient: string, tags = ['rice', 'packable']) {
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
    tags,
    // A name the catalog does not know needs its allergens declared (none).
    ingredients: [{ key: 'base', name: ingredient, qty: 200, unit: 'g', contains: [] }],
    steps: ['Preparar.'],
  };
}

async function addRecipe(who: Who, content: unknown): Promise<string> {
  const res = await api(who.app, 'POST', '/api/recipes', { cookie: who.cookie, body: { content } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

/** A stored week from the real planner; returns its rev and the shared recipes. */
async function seedWeek(who: Who, start = THIS) {
  for (const n of ['um', 'dois', 'tres', 'quatro', 'cinco'])
    await addRecipe(who, recipe(`Arroz ${n}`, 'Arroz cozido'));
  const res = await api(who.app, 'POST', `/api/weeks/${start}/generate`, {
    cookie: who.cookie,
    body: { rev: null },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { week: { rev: number } }).week.rev;
}

async function setRecurringMilk(who: Who, on: boolean) {
  const res = await api(who.app, 'PATCH', `/api/products/${encodeURIComponent(MILK)}`, {
    cookie: who.cookie,
    body: { recurring: on ? { everyWeeks: 1, qty: 1000 } : null },
  });
  expect(res.status).toBe(200);
}

interface PersonRow {
  id: string;
  doc: { meals: Record<string, unknown>[] } & Record<string, unknown>;
  rev: number;
}
async function personRow(personId: string, start = THIS): Promise<PersonRow> {
  const [row] = await t.query<PersonRow>(
    `select p.id, p.doc, p.rev from week_plan_person p join week_plan w on w.id = p.week_plan_id
     where w.start = '${start}' and p.person_id = '${personId}'`,
  );
  if (!row) throw new Error('no person row');
  return row;
}
async function writePerson(row: PersonRow, doc: unknown, bump = true) {
  const text = JSON.stringify(doc).replaceAll("'", "''");
  await t.query(
    `update week_plan_person set doc = '${text}'::jsonb, rev = ${String(bump ? row.rev + 1 : row.rev)}
     where id = '${row.id}'`,
  );
}

/** A personal breakfast on Friday with `recipeId` (and a plan item with a food) for `personId`. */
function breakfast(personId: string, recipeId: string) {
  return {
    key: `2026-12-04:breakfast:${personId}`,
    date: '2026-12-04',
    slot: 'breakfast',
    recipeId,
    scale: 1,
    items: [
      {
        groupId: 'grupo-sintetico',
        equivalent: 0,
        foodId: 'leite-meio-gordo',
        portions: 1,
        grams: 250,
      },
    ],
    gaps: [],
    fit: null,
    why: [],
  };
}
async function putPersonal(personId: string, meals: Record<string, unknown>[], bump = true) {
  const row = await personRow(personId);
  const keys = new Set(meals.map((m) => m.key));
  await writePerson(
    row,
    { ...row.doc, meals: [...row.doc.meals.filter((m) => !keys.has(m.key)), ...meals] },
    bump,
  );
}
async function dropPersonal(personId: string, key: string) {
  const row = await personRow(personId);
  await writePerson(row, { ...row.doc, meals: row.doc.meals.filter((m) => m.key !== key) });
}

/** Stored generated rows without row ids and write times (what a twin run must reproduce). */
async function storedLines(household: string) {
  return t.query(
    `select i.item_key, i.name, i.aisle, i.unit, i.qty, i.packs, i.cooked, i.to_check, i.from_meal,
            i.from_recurring, i.uses, i.checked, i.at_home, i.removed
     from shopping_item i join shopping_list l on l.id = i.list_id
     where i.household_id = '${household}' order by i.item_key, i.unit`,
  );
}
const allRows = (household: string) =>
  t.query<{ t: string; r: unknown }>(
    `select 'item' as t, to_jsonb(i) as r from shopping_item i where household_id = '${household}'
     union all select 'list', to_jsonb(l) from shopping_list l where household_id = '${household}'
     order by 1, 2`,
  );

describe('POST /api/shopping/:start/generate (AC3)', () => {
  it('refuses weeks out of range and malformed bodies, and requires a session', async () => {
    for (const start of ['2026-11-23', '2026-12-14', '2026-12-01', 'x'])
      expect(await json(await generate(a(), null, start))).toEqual({
        code: 'WEEK_OUT_OF_RANGE',
      });
    expect((await generate(a(), null, '2026-12-01')).status).toBe(400);
    for (const rev of [-1, 1.5, '1', undefined, true]) {
      const res = await generate(a(), rev);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: 'INVALID_BODY' });
    }
    const extra = await api(a().app, 'POST', `/api/shopping/${THIS}/generate`, {
      cookie: a().cookie,
      body: { rev: null, start: THIS },
    });
    expect(extra.status).toBe(400);
    expect(
      (await api(hh.h.app, 'POST', `/api/shopping/${THIS}/generate`, { body: { rev: null } }))
        .status,
    ).toBe(401);
    expect(await t.query('select * from shopping_list')).toEqual([]);
  });

  it('with no stored week, makes a recurring-only list; rev is a compare-and-swap', async () => {
    await setRecurringMilk(a(), true);
    const res = await generate(a(), null, NEXT);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await json(res);
    expect(body.weeks[1]).toMatchObject({
      start: NEXT,
      status: 'none',
      list: { rev: 1, generatedAt: NOW.toISOString(), weekChanged: false },
    });
    expect(body.items).toEqual([
      expect.objectContaining({ start: NEXT, key: MILK, origins: ['recurring'], uses: [] }),
    ]);
    expect(body.recipes).toEqual({});

    for (const rev of [null, 0, 2])
      expect(await json(await generate(b(), rev, NEXT))).toEqual({ code: 'LIST_STALE' });
    expect((await generate(b(), rev1(body), NEXT)).status).toBe(200);
    expect((await json(await get(a()))).weeks[1]?.list?.rev).toBe(2);
  });

  it('builds lines from the stored week and recurring items, with origins and shared uses', async () => {
    await seedWeek(a());
    await setRecurringMilk(a(), true);
    const body = await json(await generate(b(), null));
    expect(body.weeks[0]).toMatchObject({
      status: 'proposta',
      list: { rev: 1, weekChanged: false },
    });
    const rice = body.items.find((i) => i.key === RICE);
    expect(rice).toMatchObject({ start: THIS, origins: ['meal'], checked: false, atHome: false });
    expect(rice?.qty).toBeGreaterThan(0);
    expect(rice?.uses.length).toBeGreaterThan(0);
    for (const id of rice?.uses ?? []) expect(body.recipes[id]).toMatch(/^Arroz /);
    expect(body.items.find((i) => i.key === MILK)).toMatchObject({
      origins: ['recurring'],
      uses: [],
    });
    // `qty` is the rounded buy: never more than one decimal, never the exact need.
    for (const i of body.items) if (i.qty !== null) expect(Number.isInteger(i.qty * 10)).toBe(true);
  });

  it('merges by key: keeps ids and flags, drops unchecked lines no longer needed, keeps checked ones', async () => {
    await seedWeek(a());
    await setRecurringMilk(a(), true);
    await ops(a(), [{ op: 'add', id: ID(1), key: RICE, at: NOW.getTime() }]);
    const first = await json(await generate(a(), null));
    const rice = first.items.find((i) => i.key === RICE && i.start === THIS);
    const milk = first.items.find((i) => i.key === MILK);
    if (!rice || !milk) throw new Error('missing lines');
    await ops(b(), [
      { op: 'check', id: rice.id, value: true, at: NOW.getTime() },
      { op: 'atHome', id: milk.id, value: true, at: NOW.getTime() },
    ]);

    const same = await json(await generate(a(), 1));
    expect(same.items.find((i) => i.id === rice.id)).toMatchObject({ checked: true });
    expect(same.items.find((i) => i.id === milk.id)).toMatchObject({ atHome: true });
    expect(same.items.find((i) => i.id === ID(1))).toMatchObject({
      start: null,
      origins: ['manual'],
    });

    // Milk is no longer recurring and was never checked: it leaves. Rice is checked: it stays.
    await setRecurringMilk(a(), false);
    await ops(b(), [{ op: 'atHome', id: milk.id, value: false, at: NOW.getTime() }]);
    await t.query(`delete from week_plan where household_id = '${hh.ids.h1}'`);
    const after = await json(await generate(a(), 2));
    expect(after.items.map((i) => i.id).sort()).toEqual([ID(1), rice.id].sort());
    expect(after.weeks[0]?.list?.rev).toBe(3);
  });

  it('a refresh with nothing changed writes no line: stored rows keep their updated_at', async () => {
    await seedWeek(a());
    await setRecurringMilk(a(), true);
    const first = await json(await generate(a(), null));
    expect(first.items.length).toBeGreaterThan(1);
    const OLD = '2020-01-01T00:00:00.000Z';
    await t.query(`update shopping_item set updated_at = '${OLD}'`);
    const again = await json(await generate(b(), 1));
    expect(again.items).toEqual(first.items);
    const rows = await t.query<{ updated_at: Date }>('select updated_at from shopping_item');
    expect(rows.length).toBe(first.items.length);
    for (const r of rows) expect(new Date(r.updated_at).toISOString()).toBe(OLD);
  });

  it('shares the per-person limit with /ops: 429 RATE_LIMITED with retry-after, per person', async () => {
    for (let i = 0; i < SHOPPING_RATE_LIMIT.max; i++) await ops(a(), []);
    const limited = await generate(a(), null);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ code: 'RATE_LIMITED' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(await t.query('select * from shopping_list')).toEqual([]);
    expect((await generate(b(), null)).status).toBe(200);
  }, 60_000);

  it('answers 500 with codes only when a stored week or person doc fails to load', async () => {
    await seedWeek(a());
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await putPersonal(hh.ids.personB, [{ key: 'bad', secret: 'Pessoa B privada' }]);
    const bad = await generate(a(), null);
    expect(bad.status).toBe(500);
    const logged = JSON.stringify(spy.mock.calls);
    expect(logged).toMatch(/week_doc_invalid:/);
    expect(logged).not.toContain('Pessoa B');
    expect(await t.query('select * from shopping_list')).toEqual([]);

    await t.query(`update week_plan set doc = '{"v": 2}' where household_id = '${hh.ids.h1}'`);
    expect((await generate(b(), null)).status).toBe(500);
  });
});

function rev1(body: Body): number {
  return body.weeks[1]?.list?.rev ?? -1;
}

describe('weekChanged (AC4)', () => {
  it('turns true when the household week or any member row changes, false again after a refresh', async () => {
    const rev = await seedWeek(a());
    await generate(a(), null);
    expect((await json(await get(b()))).weeks[0]?.list?.weekChanged).toBe(false);

    // A household change (approval writes the week doc).
    const ok = await api(a().app, 'POST', `/api/weeks/${THIS}/approve`, {
      cookie: a().cookie,
      body: { rev, approved: true },
    });
    expect(ok.status).toBe(200);
    expect((await json(await get(b()))).weeks[0]?.list?.weekChanged).toBe(true);
    expect((await json(await generate(b(), 1))).weeks[0]?.list?.weekChanged).toBe(false);

    // Only A's own row changes: B learns that something changed, nothing more.
    const row = await personRow(hh.ids.personA);
    await writePerson(row, row.doc);
    const body = await json(await get(b()));
    expect(body.weeks[0]?.list?.weekChanged).toBe(true);
    expect(Object.keys(body.weeks[0]?.list ?? {}).sort()).toEqual([
      'generatedAt',
      'rev',
      'weekChanged',
    ]);
  });

  it('stays false for sick, freeMeal and sharing switches, and those leave every row identical', async () => {
    await seedWeek(a());
    await generate(a(), null);
    const before = await allRows(hh.ids.h1);
    const mode = (m: unknown) =>
      api(a().app, 'POST', '/api/me/context/ops', {
        cookie: a().cookie,
        body: { ops: [{ op: 'putPrivateMode', mode: m }] },
      });
    expect((await mode({ kind: 'sick', from: '2026-12-02', to: '2026-12-03' })).status).toBe(200);
    expect((await mode({ kind: 'freeMeal', date: '2026-12-04', meal: 'dinner' })).status).toBe(200);
    const share = await api(a().app, 'PATCH', '/api/me/sharing', {
      cookie: a().cookie,
      body: { personalMeals: false, portions: false },
    });
    expect(share.status).toBe(200);
    for (const who of [a(), b()])
      expect((await json(await get(who))).weeks[0]?.list?.weekChanged).toBe(false);
    expect(await allRows(hh.ids.h1)).toEqual(before);
  });
});

describe('bank refs on shared cells (042c review)', () => {
  const REF = 'bank:ideia-grao';
  const prepared = (content: unknown): PreparedRecipe => {
    const p = prepareRecipe(content, foodReference());
    if (!p.ok) throw new Error('prepare failed');
    return p;
  };

  /** Puts `REF` on the first shared cell still to come; returns its key. */
  async function putRef(): Promise<string> {
    const [row] = await t.query<{ doc: { meals: Record<string, unknown>[] } }>(
      `select doc from week_plan where household_id = '${hh.ids.h1}' and start = '${THIS}'`,
    );
    if (!row) throw new Error('no week');
    const cell = row.doc.meals.find(
      (m) => m.kind === 'shared' && m.recipeId !== null && (m.date as string) >= '2026-12-02',
    );
    if (!cell) throw new Error('no shared cell');
    const doc = {
      ...row.doc,
      meals: row.doc.meals.map((m) => (m.key === cell.key ? { ...m, recipeId: REF } : m)),
    };
    const text = JSON.stringify(doc).replaceAll("'", "''");
    await t.query(
      `update week_plan set doc = '${text}'::jsonb, rev = rev + 1 where household_id = '${hh.ids.h1}'`,
    );
    return cell.key as string;
  }

  it('generate and GET resolve a ref from the bank, then from the household copy', async () => {
    await seedWeek(a());
    bank = new Map([['ideia-grao', prepared(recipe('Ideia grão', 'Grão sintético'))]]);
    await putRef();

    const gen = await generate(a(), null);
    expect(gen.status).toBe(200);
    const body = await json(gen);
    const grain = body.items.find((i) => i.uses.includes(REF));
    expect(grain).toMatchObject({ start: THIS, origins: ['meal'] });
    expect(grain?.key).toMatch(/^name:gr/);
    expect(grain?.qty).toBeGreaterThan(0);
    expect(body.recipes[REF]).toBe('Ideia grão');
    const read = await get(b());
    expect(read.status).toBe(200);
    expect(await json(read)).toEqual(body);

    // The household's copy of the idea wins over the bank entry.
    const copy = await addRecipe(a(), recipe('Cópia da ideia', 'Feijão sintético'));
    await t.query(`update recipe set bank_id = 'ideia-grao', origin = 'bank' where id = '${copy}'`);
    const again = await json(await generate(a(), 1));
    const beans = again.items.find((i) => i.uses.includes(REF));
    expect(beans?.key).toMatch(/^name:feij/);
    expect(again.recipes[REF]).toBe('Cópia da ideia');
    expect(again.items.some((i) => i.key.startsWith('name:gr'))).toBe(false);

    // A stored `uses` holding a ref never fails the read, even when the bank no longer knows it.
    bank = new Map();
    await t.query(`update recipe set archived_at = now() where id = '${copy}'`);
    const late = await get(a());
    expect(late.status).toBe(200);
    expect((await json(late)).recipes[REF]).toBeUndefined();
  });
});

describe('privacy (AC5, critical)', () => {
  const ids = () => [hh.ids.personA, hh.ids.personB, hh.ids.h1];

  it("never puts A's personal-meal recipe, member ids, need, scale or markers in B's bodies", async () => {
    await seedWeek(a());
    const secret = await addRecipe(a(), recipe(SECRET_RECIPE, 'Flocos sintéticos', ['breakfast']));
    await putPersonal(hh.ids.personA, [breakfast(hh.ids.personA, secret)]);
    // Plan text markers in A's row (ADR-020): they must never reach a list.
    const row = await personRow(hh.ids.personA);
    await writePerson(row, { ...row.doc, ruleShort: ['regra-sintetica-§'] });
    const gen = await generate(b(), null);
    const bodies = [await gen.text(), await (await get(b())).text(), await (await get(a())).text()];
    for (const text of bodies) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(SECRET_RECIPE);
      for (const id of ids()) expect(text).not.toContain(id);
      expect(text).not.toContain('§');
      expect(text).not.toMatch(/"(need|scale|slot|date|memberId|personId|stamp|sourceStamp)"/);
    }
    const body = JSON.parse(bodies[1] ?? '{}') as Body;
    // The personal-only line is on the list, anonymous and with no recipe.
    const flakes = body.items.find((i) => i.key.startsWith('name:flocos'));
    expect(flakes).toMatchObject({ origins: ['meal'], uses: [] });
    const shared = new Set(Object.keys(body.recipes));
    for (const i of body.items) for (const u of i.uses) expect(shared.has(u)).toBe(true);
    const stored = JSON.stringify(await allRows(hh.ids.h1));
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain(hh.ids.personA);
    expect(stored).not.toContain(hh.ids.personB);
  });

  it('no /api/shopping body carries the source stamp, by key or by value (042c review)', async () => {
    await seedWeek(a());
    await setRecurringMilk(a(), true);
    const gen = await generate(a(), null);
    const [list] = await t.query<{ source_stamp: string }>(
      `select source_stamp from shopping_list where household_id = '${hh.ids.h1}'`,
    );
    const stamp = list?.source_stamp ?? '';
    expect(stamp).toMatch(/^[0-9a-f]{32}$/);
    const first = (await json(await get(a()))).items[0];
    if (!first) throw new Error('no line');
    const bodies = [
      await gen.text(),
      await (await get(a())).text(),
      await (await get(b())).text(),
      await (
        await ops(b(), [{ op: 'check', id: first.id, value: true, at: NOW.getTime() }])
      ).text(),
      await (await generate(b(), 1)).text(),
    ];
    for (const text of bodies) {
      expect(text).not.toContain(stamp);
      expect(text).not.toMatch(/source_?stamp/i);
    }
  });

  it("twin run: a change to A's row that keeps its demand leaves B's list identical", async () => {
    await seedWeek(a());
    const secret = await addRecipe(a(), recipe(SECRET_RECIPE, 'Flocos sintéticos', ['breakfast']));
    await putPersonal(hh.ids.personA, [breakfast(hh.ids.personA, secret)]);
    const first = await json(await generate(a(), null));
    const lines = await storedLines(hh.ids.h1);

    const row = await personRow(hh.ids.personA);
    await writePerson(row, {
      ...row.doc,
      ruleShort: ['regra-sintetica-§'],
      meals: row.doc.meals.map((m) => ({ ...m, why: [], fit: null, gaps: [] })),
    });
    const second = await json(await generate(a(), 1));
    expect(await storedLines(hh.ids.h1)).toEqual(lines);
    expect(second.items).toEqual(first.items);
    expect(second.recipes).toEqual(first.recipes);
    const bBody = await (await get(b())).text();
    expect(bBody).not.toContain('§');
  });

  it('swapping who owns a personal meal leaves the stored lines identical', async () => {
    await seedWeek(a());
    const secret = await addRecipe(a(), recipe(SECRET_RECIPE, 'Flocos sintéticos', ['breakfast']));
    await putPersonal(hh.ids.personA, [breakfast(hh.ids.personA, secret)]);
    const first = await json(await generate(a(), null));
    const lines = await storedLines(hh.ids.h1);

    await dropPersonal(hh.ids.personA, `2026-12-04:breakfast:${hh.ids.personA}`);
    await putPersonal(hh.ids.personB, [breakfast(hh.ids.personB, secret)]);
    const second = await json(await generate(b(), 1));
    expect(await storedLines(hh.ids.h1)).toEqual(lines);
    expect(second.items).toEqual(first.items);
  });

  it('C reads and writes only H2 rows; A and B never touch H2', async () => {
    await seedWeek(a());
    // H2 has its own week at the same start, with a personal meal of C's.
    await seedWeek(c());
    const cSecret = await addRecipe(c(), recipe('Papas de C', 'Sêmola sintética', ['breakfast']));
    await putPersonal(hh.ids.personC, [breakfast(hh.ids.personC, cSecret)]);
    await setRecurringMilk(c(), true);
    await generate(a(), null);
    const h1 = await allRows(hh.ids.h1);
    const cBody = await json(await generate(c(), null));
    expect(cBody.items.map((i) => i.key)).toContain(MILK);
    expect(cBody.weeks[0]).toMatchObject({
      status: 'proposta',
      list: { rev: 1, weekChanged: false },
    });
    expect(await allRows(hh.ids.h1)).toEqual(h1);
    // C's rev numbers are its own: H1's list at rev 1 does not make C's rev 1 valid twice.
    expect(await json(await generate(c(), null))).toEqual({ code: 'LIST_STALE' });

    const h2 = await allRows(hh.ids.h2);
    await generate(a(), 1);
    await generate(b(), 2);
    expect(await allRows(hh.ids.h2)).toEqual(h2);
    const cText = await (await get(c())).text();
    for (const id of h1Ids(await allRows(hh.ids.h1))) expect(cText).not.toContain(id);

    // H1's week changes (A's row and the household doc): C's stamp is untouched.
    const row = await personRow(hh.ids.personA);
    await writePerson(row, row.doc);
    await t.query(`update week_plan set rev = rev + 1 where household_id = '${hh.ids.h1}'`);
    expect((await json(await get(a()))).weeks[0]?.list?.weekChanged).toBe(true);
    expect((await json(await get(c()))).weeks[0]?.list?.weekChanged).toBe(false);
    expect(await allRows(hh.ids.h2)).toEqual(h2);
  });

  it("A out and B on lunch box with sharing off: B's cells name nothing in A's bodies or the rows", async () => {
    const attend = async (who: Who, memberId: string, value: string) => {
      const res = await api(who.app, 'POST', '/api/household/context/ops', {
        cookie: who.cookie,
        body: {
          ops: [
            {
              op: 'setAttendance',
              memberId,
              from: '2026-12-02',
              to: '2026-12-04',
              meals: ['lunch'],
              value,
            },
          ],
        },
      });
      expect(res.status).toBe(200);
    };
    await attend(a(), hh.ids.personA, 'out');
    await attend(b(), hh.ids.personB, 'lunchbox');
    const off = await api(b().app, 'PATCH', '/api/me/sharing', {
      cookie: b().cookie,
      body: { personalMeals: false },
    });
    expect(off.status).toBe(200);
    await seedWeek(a());

    // B's lunch-box cells get a recipe no shared cell uses, so any leak is attributable.
    const secret = await addRecipe(b(), recipe(SECRET_RECIPE, 'Grão privado sintético'));
    const [stored] = await t.query<{ doc: { meals: Record<string, unknown>[] } }>(
      `select doc from week_plan where household_id = '${hh.ids.h1}' and start = '${THIS}'`,
    );
    if (!stored) throw new Error('no week');
    const boxes = stored.doc.meals.filter(
      (m) => m.kind === 'lunchbox' && m.recipeId !== null && (m.date as string) >= '2026-12-02',
    );
    expect(boxes.length).toBeGreaterThan(0);
    for (const m of boxes) expect(m.eaters).toEqual([hh.ids.personB]);
    const keys = new Set(boxes.map((m) => m.key));
    const doc = {
      ...stored.doc,
      meals: stored.doc.meals.map((m) => (keys.has(m.key) ? { ...m, recipeId: secret } : m)),
    };
    const text = JSON.stringify(doc).replaceAll("'", "''");
    await t.query(
      `update week_plan set doc = '${text}'::jsonb, rev = rev + 1 where household_id = '${hh.ids.h1}'`,
    );

    const gen = await generate(a(), null);
    expect(gen.status).toBe(200);
    const bodies = [await gen.text(), await (await get(a())).text()];
    for (const body of bodies) {
      expect(body).not.toContain(secret);
      expect(body).not.toContain(SECRET_RECIPE);
      expect(body).not.toContain(hh.ids.personB);
      expect(body).not.toContain(hh.ids.personA);
    }
    const body = JSON.parse(bodies[1] ?? '{}') as Body;
    // The lunch-box food is bought, anonymously: no recipe and no name for it.
    const grain = body.items.find((i) => i.key.startsWith('name:gr'));
    expect(grain).toMatchObject({ origins: ['meal'], uses: [] });
    expect(Object.keys(body.recipes)).not.toContain(secret);
    for (const i of body.items) expect(i.uses).not.toContain(secret);
    const rows = JSON.stringify(await allRows(hh.ids.h1));
    expect(rows).not.toContain(secret);
    expect(rows).not.toContain(SECRET_RECIPE);
    expect(rows).not.toContain(hh.ids.personB);
    expect(rows).not.toContain(hh.ids.personA);
  });

  it('takes no household or person id in any route', () => {
    const paths = hh.h.app.routes
      .filter((r) => r.path.startsWith('/api/shopping'))
      .map((r) => r.path.replace(':start', ''));
    expect(paths.filter((p) => p.includes(':'))).toEqual([]);
  });
});

function h1Ids(rows: { r: unknown }[]): string[] {
  return rows.map((x) => (x.r as { id: string }).id);
}
