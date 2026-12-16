/**
 * Contract tests for `/api/shopping` (spec 042b). Synthetic data only: H1 = A (owner) + B
 * (partner), H2 = C. Fixed clock: Wednesday 2026-12-02 (Lisbon), whose week starts on Monday
 * 2026-11-30.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SHOPPING_BODY_LIMIT } from './shopping.ts';
import { SHOPPING_RATE_LIMIT } from '../db/mcp-principal.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';

let now = new Date('2026-12-02T10:00:00Z');
let t: TestDb;
let hh: Household;

const DAY = 86_400_000;
const THIS = '2026-11-30';
const NEXT = '2026-12-07';
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const RICE = 'food:arroz-cru';
const MILK = 'food:leite-meio-gordo';

beforeEach(async () => {
  now = new Date('2026-12-02T10:00:00Z');
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => now } });
}, 120_000);
afterEach(async () => {
  await t.close();
});

const a = () => ({ app: hh.h.app, cookie: hh.cookies.a });
const b = () => ({ app: hh.h.app, cookie: hh.cookies.b });
const c = () => ({ app: hh.hc.app, cookie: hh.cookies.c });
type Who = ReturnType<typeof a>;

interface Body {
  weeks: { start: string; status: string; list: unknown }[];
  items: Record<string, unknown>[];
  recipes: Record<string, string>;
  ignored?: number;
}
const json = async <T = Body>(res: Response) => (await res.json()) as T;
const get = (who: Who, headers?: Record<string, string>) =>
  api(who.app, 'GET', '/api/shopping', { cookie: who.cookie, ...(headers ? { headers } : {}) });
const ops = (who: Who, body: unknown) =>
  api(who.app, 'POST', '/api/shopping/ops', { cookie: who.cookie, body });
const at = () => now.getTime();

async function seedGenerated(household: string, rows: { id: string; sql: string }[] = []) {
  const [l] = await t.query<{ id: string }>(
    `insert into shopping_list (household_id, start, rev, generated_at)
     values ('${household}', '${THIS}', 3, '2026-12-01T08:00:00Z') returning id`,
  );
  if (!l) throw new Error('no list');
  for (const r of rows)
    await t.query(
      `insert into shopping_item (id, household_id, list_id, item_key, name, aisle, unit, qty, packs, from_meal, uses ${r.sql}`.replace(
        '__LIST__',
        l.id,
      ),
    );
  return l.id;
}

describe('GET /api/shopping', () => {
  it('answers an empty household list with two weeks, no-store and an ETag', async () => {
    const res = await get(a());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{32}"$/);
    expect(await json(res)).toEqual({
      weeks: [
        { start: THIS, status: 'none', list: null },
        { start: NEXT, status: 'none', list: null },
      ],
      items: [],
      recipes: {},
    });
  });

  it('answers 304 for a matching If-None-Match and 200 once the list changes', async () => {
    const first = await get(a());
    const etag = first.headers.get('etag') ?? '';
    const same = await get(b(), { 'if-none-match': etag });
    expect(same.status).toBe(304);
    expect(await same.text()).toBe('');
    await ops(a(), { ops: [{ op: 'add', id: ID(1), key: RICE, at: at() }] });
    const changed = await get(b(), { 'if-none-match': etag });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
  });

  it('requires a session', async () => {
    const res = await api(hh.h.app, 'GET', '/api/shopping');
    expect(res.status).toBe(401);
  });

  it('lists generated lines of this and next week with rounded buy only, and uses recipes', async () => {
    const [r] = await t.query<{ id: string }>(
      `insert into recipe (household_id, content, name_key)
       values ('${hh.ids.h1}', '{"v":1,"name":"Receita sintetica"}', 'receita sintetica') returning id`,
    );
    const [other] = await t.query<{ id: string }>(
      `insert into recipe (household_id, content, name_key)
       values ('${hh.ids.h1}', '{"v":1,"name":"Nao usada"}', 'nao usada') returning id`,
    );
    if (!r || !other) throw new Error('no recipe');
    await seedGenerated(hh.ids.h1, [
      {
        id: ID(10),
        sql: `, from_recurring) values ('${ID(10)}', '${hh.ids.h1}', '__LIST__', '${RICE}', 'Arroz', 'dryGoods', 'g', 1000, '[{"size":1000,"count":1}]', true, '{${r.id}}', true)`,
      },
      {
        id: ID(11),
        sql: `) values ('${ID(11)}', '${hh.ids.h1}', '__LIST__', '${MILK}', 'Leite', 'dairy', 'ml', null, '[]', true, '{}')`,
      },
    ]);
    const body = await json(await get(b()));
    expect(body.weeks[0]).toMatchObject({
      start: THIS,
      list: { rev: 3, generatedAt: '2026-12-01T08:00:00.000Z', weekChanged: false },
    });
    expect(body.weeks[1]?.list).toBeNull();
    expect(body.items).toEqual([
      expect.objectContaining({ id: ID(11), aisle: 'dairy', qty: null, uses: [] }),
      {
        id: ID(10),
        start: THIS,
        key: RICE,
        name: 'Arroz',
        aisle: 'dryGoods',
        unit: 'g',
        qty: 1000,
        packs: [{ size: 1000, count: 1 }],
        cooked: false,
        check: false,
        origins: ['meal', 'recurring'],
        uses: [r.id],
        checked: false,
        atHome: false,
      },
    ]);
    expect(body.recipes).toEqual({ [r.id]: 'Receita sintetica' });
    expect(Object.keys(body.items[1] ?? {})).not.toContain('need');
  });

  it('hides removed lines, expired cart items and lines of weeks out of range', async () => {
    const list = await seedGenerated(hh.ids.h1);
    const old = await t.query<{ id: string }>(
      `insert into shopping_list (household_id, start) values ('${hh.ids.h1}', '2026-11-23') returning id`,
    );
    const row = (id: number, extra: string) =>
      t
        .query(`insert into shopping_item (id, household_id, item_key, name, aisle, unit ${extra}`)
        .then(() => id);
    await row(
      20,
      `, checked, checked_at) values ('${ID(20)}', '${hh.ids.h1}', '${RICE}', 'Recente', 'dryGoods', 'g', true, ${String(at() - 2 * DAY)})`,
    );
    await row(
      21,
      `, checked, checked_at) values ('${ID(21)}', '${hh.ids.h1}', '${MILK}', 'Antigo', 'dairy', 'ml', true, ${String(at() - 5 * DAY)})`,
    );
    await row(
      22,
      `, removed, removed_at) values ('${ID(22)}', '${hh.ids.h1}', 'name:x', 'Removido', 'other', 'unit', true, ${String(at())})`,
    );
    await t.query(
      `insert into shopping_item (id, household_id, list_id, item_key, name, aisle, unit, qty, from_meal)
       values ('${ID(23)}', '${hh.ids.h1}', '${old[0]?.id ?? ''}', 'food:x', 'Semana passada', 'other', 'g', 5, true),
              ('${ID(24)}', '${hh.ids.h1}', '${list}', 'food:y', 'Removida gerada', 'other', 'g', 5, true)`,
    );
    await t.query(`update shopping_item set removed = true, removed_at = 1 where id = '${ID(24)}'`);
    const body = await json(await get(a()));
    expect(body.items.map((i) => i.id)).toEqual([ID(20)]);
  });
});

describe('POST /api/shopping/ops', () => {
  it('adds a manual item from the server index; both members see it', async () => {
    const res = await ops(a(), { ops: [{ op: 'add', id: ID(1), key: RICE, at: at() }] });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.ignored).toBe(0);
    expect(body.items).toEqual([
      expect.objectContaining({
        id: ID(1),
        start: null,
        key: RICE,
        origins: ['manual'],
        qty: null,
        checked: false,
        atHome: false,
      }),
    ]);
    expect(typeof body.items[0]?.name).toBe('string');
    expect((await json(await get(b()))).items).toHaveLength(1);
  });

  it('ignores unknown keys, duplicate open keys, unknown ids and replays; counts all but the replay', async () => {
    const add = { op: 'add', id: ID(1), key: RICE, at: at() };
    await ops(a(), { ops: [add] });
    const body = await json(
      await ops(b(), {
        ops: [
          add,
          { op: 'add', id: ID(2), key: RICE, at: at() },
          { op: 'add', id: ID(3), key: 'food:nao-existe', at: at() },
          { op: 'check', id: ID(99), value: true, at: at() },
        ],
      }),
    );
    // AC2: the replayed add is harmless and not counted; the other three are rejected.
    expect(body.ignored).toBe(3);
    expect(body.items).toHaveLength(1);
  });

  it('is a last-write-wins register with true winning ties, in any order', async () => {
    await ops(a(), { ops: [{ op: 'add', id: ID(1), key: RICE, at: at() - 10_000 }] });
    const t0 = at() - 5000;
    const late = { op: 'check', id: ID(1), value: false, at: t0 + 1 };
    const early = { op: 'check', id: ID(1), value: true, at: t0 };
    const r1 = await json(await ops(a(), { ops: [late, early] }));
    expect(r1.items[0]?.checked).toBe(false);
    const replay = await json(await ops(b(), { ops: [early] }));
    expect(replay.items[0]?.checked).toBe(false);
    expect(replay.ignored).toBe(1);
    const tie = await json(
      await ops(b(), {
        ops: [{ op: 'check', id: ID(1), value: true, at: t0 + 1 }],
      }),
    );
    expect(tie.items[0]?.checked).toBe(true);
    const tieDown = await json(
      await ops(a(), { ops: [{ op: 'check', id: ID(1), value: false, at: t0 + 1 }] }),
    );
    expect(tieDown.items[0]?.checked).toBe(true);
    expect(tieDown.ignored).toBe(1);
  });

  it('clamps future times to now and ignores ops older than 7 days', async () => {
    await ops(a(), { ops: [{ op: 'add', id: ID(1), key: RICE, at: at() }] });
    const future = await json(
      await ops(a(), { ops: [{ op: 'check', id: ID(1), value: true, at: at() + 10 * DAY }] }),
    );
    expect(future.items[0]?.checked).toBe(true);
    // The stored time is `now`, so a real check-off a second later still wins.
    const undo = await json(
      await ops(a(), { ops: [{ op: 'check', id: ID(1), value: false, at: at() + 1 }] }),
    );
    expect(undo.items[0]?.checked).toBe(true);
    const old = await json(
      await ops(a(), { ops: [{ op: 'atHome', id: ID(1), value: true, at: at() - 8 * DAY }] }),
    );
    expect(old.items[0]?.atHome).toBe(false);
    expect(old.ignored).toBe(1);
  });

  it('removes with the same register semantics and hides the item', async () => {
    await ops(a(), { ops: [{ op: 'add', id: ID(1), key: RICE, at: at() - 2000 }] });
    const gone = await json(
      await ops(b(), { ops: [{ op: 'remove', id: ID(1), value: true, at: at() - 1000 }] }),
    );
    expect(gone.items).toEqual([]);
    const back = await json(
      await ops(a(), { ops: [{ op: 'remove', id: ID(1), value: false, at: at() }] }),
    );
    expect(back.items).toHaveLength(1);
  });

  it.each([
    ['no body', undefined],
    ['not an object', []],
    ['no ops key', {}],
    ['extra key', { ops: [{ op: 'add', id: ID(1), key: RICE, at: 1 }], x: 1 }],
    ['empty ops', { ops: [] }],
    [
      'too many ops',
      { ops: Array.from({ length: 101 }, () => ({ op: 'add', id: ID(1), key: RICE, at: 1 })) },
    ],
    ['bad id', { ops: [{ op: 'check', id: 'x', value: true, at: 1 }] }],
    ['bad op', { ops: [{ op: 'nuke', id: ID(1), value: true, at: 1 }] }],
    ['bad value', { ops: [{ op: 'check', id: ID(1), value: 1, at: 1 }] }],
    ['bad at', { ops: [{ op: 'check', id: ID(1), value: true, at: 'now' }] }],
    ['add with value', { ops: [{ op: 'add', id: ID(1), key: RICE, value: true, at: 1 }] }],
    ['bad key', { ops: [{ op: 'add', id: ID(1), key: 'arroz', at: 1 }] }],
  ])('rejects %s with 400 INVALID_BODY', async (_n, body) => {
    const res = await ops(a(), body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'INVALID_BODY' });
  });

  it('rejects a body over the cap with 413', async () => {
    const res = await ops(a(), { ops: [], pad: 'x'.repeat(SHOPPING_BODY_LIMIT) });
    expect(res.status).toBe(413);
  });

  it('refuses a foreign Origin', async () => {
    const res = await api(a().app, 'POST', '/api/shopping/ops', {
      cookie: a().cookie,
      origin: 'https://evil.example',
      body: { ops: [{ op: 'add', id: ID(1), key: RICE, at: at() }] },
    });
    expect(res.status).toBe(403);
  });

  it('answers 429 after the per-person limit, per person', async () => {
    for (let i = 0; i < SHOPPING_RATE_LIMIT.max; i++) await ops(a(), { ops: [] });
    const limited = await ops(a(), { ops: [] });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ code: 'RATE_LIMITED' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect((await ops(b(), { ops: [] })).status).toBe(400);
  }, 60_000);

  it('records a purchase once per key per week on check-off', async () => {
    await ops(a(), { ops: [{ op: 'add', id: ID(1), key: RICE, at: at() - 5000 }] });
    const usage = async () =>
      (
        await t.query<{ freq: number }>(
          `select freq from household_product where item_key = '${RICE}'`,
        )
      )[0]?.freq;
    expect(await usage()).toBeUndefined();
    await ops(a(), { ops: [{ op: 'check', id: ID(1), value: true, at: at() - 4000 }] });
    const once = await usage();
    expect(once).toBeGreaterThan(0);
    await ops(a(), { ops: [{ op: 'check', id: ID(1), value: false, at: at() - 3000 }] });
    await ops(a(), { ops: [{ op: 'check', id: ID(1), value: true, at: at() - 2000 }] });
    expect(await usage()).toBe(once);
    // An ignored (older) check does not count either.
    await ops(a(), { ops: [{ op: 'add', id: ID(2), key: MILK, at: at() - 1500 }] });
    await ops(a(), { ops: [{ op: 'check', id: ID(2), value: true, at: at() - 8 * DAY }] });
    expect(
      (await t.query(`select 1 from household_product where item_key = '${MILK}'`)).length,
    ).toBe(0);
  });
});

describe('household isolation (H2 = C)', () => {
  const snapshot = (h: string) =>
    t.query(`select * from shopping_item where household_id = '${h}' order by id`);

  it('C never sees H1 rows and cannot write them, by id or by colliding add', async () => {
    await ops(a(), { ops: [{ op: 'add', id: ID(1), key: RICE, at: at() }] });
    await seedGenerated(hh.ids.h1);
    expect((await json(await get(c()))).items).toEqual([]);
    expect((await json(await get(c()))).weeks[0]?.list).toBeNull();
    const before = await snapshot(hh.ids.h1);
    const res = await json(
      await ops(c(), {
        ops: [
          { op: 'check', id: ID(1), value: true, at: at() },
          { op: 'remove', id: ID(1), value: true, at: at() },
          { op: 'add', id: ID(1), key: MILK, at: at() },
        ],
      }),
    );
    expect(res.ignored).toBe(3);
    expect(res.items).toEqual([]);
    expect(await snapshot(hh.ids.h1)).toEqual(before);
    expect(await snapshot(hh.ids.h2)).toEqual([]);
  });

  it('A and B writes leave every H2 row identical', async () => {
    await ops(c(), { ops: [{ op: 'add', id: ID(5), key: RICE, at: at() }] });
    const before = await snapshot(hh.ids.h2);
    await ops(a(), { ops: [{ op: 'add', id: ID(6), key: RICE, at: at() }] });
    await ops(b(), { ops: [{ op: 'check', id: ID(6), value: true, at: at() }] });
    expect(await snapshot(hh.ids.h2)).toEqual(before);
    expect((await json(await get(c()))).items.map((i) => i.id)).toEqual([ID(5)]);
  });

  it('takes no household or person id in any route', () => {
    const paths = hh.h.app.routes
      .filter((r) => r.path.startsWith('/api/shopping'))
      .map((r) => `${r.method} ${r.path}`);
    // `:start` (042c generate) is a Monday, never an id.
    expect(paths.filter((p) => p.replace('/:start/', '/').includes(':'))).toEqual([]);
  });
});

async function seedWeek(who: Who, start: string) {
  for (const name of ['Arroz um', 'Arroz dois', 'Arroz tres', 'Arroz quatro', 'Arroz cinco']) {
    const res = await api(who.app, 'POST', '/api/recipes', {
      cookie: who.cookie,
      body: {
        content: {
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
        },
      },
    });
    expect(res.status).toBe(201);
  }
  const res = await api(who.app, 'POST', `/api/weeks/${start}/generate`, {
    cookie: who.cookie,
    body: { rev: null },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { week: { rev: number } }).week.rev;
}
const statuses = async (who: Who) => (await json(await get(who))).weeks.map((w) => w.status);

describe('week status (AC1)', () => {
  it('reads proposta, then aprovada once every member approved; another household sees none', async () => {
    const rev = await seedWeek(a(), THIS);
    expect(await statuses(a())).toEqual(['proposta', 'none']);
    expect(await statuses(b())).toEqual(['proposta', 'none']);
    expect(await statuses(c())).toEqual(['none', 'none']);
    const approve = (who: Who, r: number) =>
      api(who.app, 'POST', `/api/weeks/${THIS}/approve`, {
        cookie: who.cookie,
        body: { rev: r, approved: true },
      });
    expect((await approve(a(), rev)).status).toBe(200);
    expect(await statuses(a())).toEqual(['proposta', 'none']);
    expect((await approve(b(), rev + 1)).status).toBe(200);
    expect(await statuses(a())).toEqual(['aprovada', 'none']);
    expect(await statuses(c())).toEqual(['none', 'none']);
  });

  it('reads none for a stored week whose doc cannot be loaded', async () => {
    await seedWeek(a(), THIS);
    await t.query(`update week_plan set doc = '{"v": 2}' where household_id = '${hh.ids.h1}'`);
    expect(await statuses(a())).toEqual(['none', 'none']);
  });
});

describe('add and check in one batch (AC2)', () => {
  it('counts the purchase for usage learning', async () => {
    const res = await ops(a(), {
      ops: [
        { op: 'add', id: ID(50), key: RICE, at: at() - 1000 },
        { op: 'check', id: ID(50), value: true, at: at() },
      ],
    });
    expect(res.status).toBe(200);
    const rows = await t.query<{ freq: number }>(
      `select freq from household_product where household_id = '${hh.ids.h1}' and item_key = '${RICE}'`,
    );
    expect(rows).toEqual([{ freq: 1 }]);
  });
});

describe('manual item cap (AC2)', () => {
  it('ignores the 301st open manual add, and accepts one again after a removal', async () => {
    await t.query(
      `insert into shopping_item (id, household_id, item_key, name, aisle, unit)
       select gen_random_uuid(), '${hh.ids.h1}', 'food:bulk-' || g, 'Bulk', 'dryGoods', 'g'
       from generate_series(1, 300) g`,
    );
    const full = await json(
      await ops(a(), { ops: [{ op: 'add', id: ID(60), key: RICE, at: at() }] }),
    );
    expect(full.ignored).toBe(1);
    const [one] = await t.query<{ id: string }>(
      `select id from shopping_item where household_id = '${hh.ids.h1}' and item_key = 'food:bulk-1'`,
    );
    if (!one) throw new Error('no row');
    await ops(a(), { ops: [{ op: 'remove', id: one.id, value: true, at: at() }] });
    const freed = await json(
      await ops(a(), { ops: [{ op: 'add', id: ID(60), key: RICE, at: at() }] }),
    );
    expect(freed.ignored).toBe(0);
    expect(freed.items.map((i) => i.id)).toContain(ID(60));
  });
});
