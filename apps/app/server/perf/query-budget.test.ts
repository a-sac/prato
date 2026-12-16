/**
 * Spec 066i P3: query-count budgets per main route, as a ratchet. A counting `onQuery` hook on the
 * PGlite `Db` records every SQL statement a request sends. Each budget is today's count: lowering
 * it is welcome, raising it needs a reason. A property test also shows the count does not grow with
 * the volume of items, recipes and stored weeks (no N+1). Wall-clock time is never asserted.
 * Synthetic data only; fixed clock: Wednesday 2026-12-02 (Lisbon), week starting 2026-11-30.
 */
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api } from '../http/test/api.ts';
import { mcpPost, seedMcpWorld, toolsCall, type McpWorld } from '../mcp/test/mcp-client.ts';

const NOW = new Date('2026-12-02T10:00:00Z');
const THIS = '2026-11-30';
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Today's counts (spec 066i P3). Ratchet: a route may send fewer queries, never more. */
const QUERY_BUDGET = {
  me: 3,
  week: 10, // +1: a week holding bank ideas looks up the household copies (027f, one bounded query)
  today: 5,
  shopping: 9,
  shoppingOps: 18,
  shoppingEstimate: 11,
  mcpContext: 4,
} as const;
type Route = keyof typeof QUERY_BUDGET;

let t: TestDb | null = null;
let counting: string[] | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await t?.close();
  t = null;
});

function recipe(name: string) {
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
  };
}

/** A world holding `volume` recipes, shopping lines and stored weeks; returns each route's count. */
async function measureAt(volume: number): Promise<Record<Route, number>> {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  t = await createTestDb({
    onQuery: (sql) => {
      counting?.push(sql);
    },
  });
  const w: McpWorld = await seedMcpWorld(t.db, { clock: () => NOW });
  const cookie = w.cookies.a;
  const call = (method: string, path: string, body?: unknown) =>
    api(w.h.app, method, path, { cookie, ...(body === undefined ? {} : { body }) });

  // A real generated week first (needs recipes), then pad every table to `volume`.
  for (const n of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro', 'Arroz cinco']) {
    expect((await call('POST', '/api/recipes', { content: recipe(n) })).status).toBe(201);
  }
  expect((await call('POST', `/api/weeks/${THIS}/generate`, { rev: null })).status).toBe(201);
  const h1 = w.ids.h1;
  await t.query(
    `insert into recipe (household_id, content, name_key)
     select '${h1}', jsonb_build_object('v', 1, 'name', 'Extra ' || n), 'extra ' || n
     from generate_series(1, ${String(volume)}) n`,
  );
  await t.query(
    `insert into week_plan (household_id, start, doc, rev)
     select household_id, (start + (n * 7) * interval '1 day')::date, doc, rev
     from week_plan, generate_series(1, ${String(volume)}) n where start = '${THIS}'`,
  );
  const [list] = await t.query<{ id: string }>(
    `insert into shopping_list (household_id, start, rev, generated_at)
     values ('${h1}', '${THIS}', 1, '2026-12-01T08:00:00Z') returning id`,
  );
  await t.query(
    `insert into shopping_item (household_id, list_id, item_key, name, aisle, unit, qty, packs, from_meal, uses)
     select '${h1}', '${list?.id ?? ''}', 'name:item-' || n, 'Item ' || n, 'dryGoods', 'g', 100, '[]'::jsonb, true,
            array[(select id::text from recipe where name_key = 'extra ' || n)]
     from generate_series(1, ${String(volume)}) n`,
  );

  // Stores, store products and price points grow with the volume too (064b).
  await t.query(
    `insert into store (household_id, name, name_key)
     select '${h1}', 'Loja ' || n, 'loja ' || n from generate_series(1, ${String(volume)}) n`,
  );
  await t.query(
    `insert into store_product (household_id, store_id, item_key, unit, pack_size)
     select '${h1}', s.id, 'name:item-' || n, 'g', 100
     from store s, generate_series(1, ${String(volume)}) n where s.household_id = '${h1}'`,
  );
  await t.query(
    `insert into price_point (household_id, store_product_id, price_cents, observed_on, source, confidence)
     select household_id, id, 100 + n, '2026-11-20', 'manual', 'high'
     from store_product, generate_series(1, 2) n where household_id = '${h1}'`,
  );

  const count = async (fn: () => Promise<Response>): Promise<number> => {
    counting = [];
    const res = await fn();
    const n = counting.length;
    counting = null;
    expect(res.status).toBeLessThan(300);
    await res.arrayBuffer();
    return n;
  };
  return {
    me: await count(() => call('GET', '/api/me')),
    week: await count(() => call('GET', `/api/weeks/${THIS}`)),
    today: await count(() => call('GET', '/api/me/supplements/today')),
    shopping: await count(() => call('GET', '/api/shopping')),
    shoppingOps: await count(() =>
      call('POST', '/api/shopping/ops', {
        ops: [{ op: 'add', id: ID(1), key: 'food:arroz-cru', at: NOW.getTime() }],
      }),
    ),
    shoppingEstimate: await count(() => call('GET', `/api/shopping/estimate?start=${THIS}`)),
    mcpContext: await count(() => mcpPost(w.h.app, toolsCall('context'), { token: w.tokens.a })),
  };
}

describe('query budgets (ratchet)', () => {
  it('no main route sends more queries than its budget', async () => {
    const got = await measureAt(5);
    for (const route of Object.keys(QUERY_BUDGET) as Route[]) {
      expect(got[route], `${route} is counted`).toBeGreaterThan(0);
      expect(got[route], route).toBeLessThanOrEqual(QUERY_BUDGET[route]);
    }
  }, 120_000);

  it('the query count does not depend on how many rows exist (no N+1)', async () => {
    const one = await measureAt(1);
    await t?.close();
    t = null;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 50 }), async (volume) => {
        const many = await measureAt(volume);
        await t?.close();
        t = null;
        expect(many).toEqual(one);
      }),
      { seed: 66, numRuns: 2 },
    );
  }, 300_000);
});

describe('receipt undo query count', () => {
  it('is constant however many points and labels are undone', async () => {
    const run = async (n: number): Promise<number> => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      t = await createTestDb({
        onQuery: (sql) => {
          counting?.push(sql);
        },
      });
      const w = await seedMcpWorld(t.db, { clock: () => NOW });
      const cookie = w.cookies.a;
      const call = (path: string, body: unknown) => api(w.h.app, 'POST', path, { cookie, body });
      const store = (await (await call('/api/stores', { name: 'Loja Um' })).json()) as {
        store: { id: string };
      };
      // n distinct food products from the seeded index are not guaranteed, so use one key with n packs.
      const points = Array.from({ length: n }, (_, i) => ({
        key: 'food:arroz-cru',
        packSize: 100 + i,
        priceCents: 100,
        label: `ARROZ ${String(i)}`,
      }));
      const saved = await call('/api/prices/receipt', {
        storeId: store.store.id,
        observedOn: '2026-12-01',
        points,
      });
      expect(saved.status).toBe(201);
      const body = (await saved.json()) as { pointIds: string[]; filledLabels: unknown[] };
      expect(body.filledLabels).toHaveLength(n);
      counting = [];
      const res = await call('/api/prices/receipt/undo', {
        pointIds: body.pointIds,
        filledLabels: body.filledLabels,
      });
      const count = counting.length;
      counting = null;
      expect(res.status).toBe(204);
      await t.close();
      t = null;
      return count;
    };
    const one = await run(1);
    const many = await run(30);
    expect(one).toBeGreaterThan(0);
    expect(many).toBe(one);
  }, 120_000);
});
