/**
 * Spec 063b contract and privacy: the `prices` MCP tool, actions `estimate` and `stale`, through the
 * real `/mcp` route with tokens from the scripted OAuth flow. H1 = A + B, H2 = C, each seeded from
 * the same synthetic generator with distinct marker names. Fixed clock: Wednesday 2026-12-02.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveProduct } from '@prato/domain';
import { buildIndex } from '../products/reference.ts';
import { MCP_CAPABILITY_KEYS } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api } from '../http/test/api.ts';
import { estimateTokens } from './__tests__/tokens.ts';
import { connectMcp, seedMcpWorld, textOf, type McpWorld } from './test/mcp-client.ts';
import { addItem, mkProduct, mkStore, setPrice, uuid, type Who } from './test/prices-seed.ts';

let t: TestDb;
let w: McpWorld;
const now = new Date('2026-12-02T10:00:00Z');
const RICE = 'food:arroz-cru';
const MILK = 'food:leite-meio-gordo';

// The clock is fixed, so the per-user `/mcp` window never rolls over; each test starts with a fresh bucket.
beforeEach(async () => {
  await t.query('delete from auth_rate_limit');
  return () => {
    vi.restoreAllMocks();
  };
});

type Marker = 'H1' | 'H2';
const stores = (m: Marker) => [`Loja ${m} Alfa`, `Loja ${m} Beta`];
const custom = (m: Marker) => `Produto ${m} sintetico`;

/** One synthetic household: rice priced fresh in both stores, milk old at the first, a custom item unpriced. */
async function seed(who: Who, m: Marker): Promise<void> {
  const [alfa, beta] = await Promise.all(stores(m).map((n) => mkStore(who, n)));
  if (!alfa || !beta) throw new Error('store');
  const key = await mkProduct(who, custom(m));
  const base = m === 'H1' ? 10 : 20;
  await addItem(who, base + 1, RICE, now.getTime());
  await addItem(who, base + 2, MILK, now.getTime());
  await addItem(who, base + 3, key, now.getTime());
  await setPrice(who, alfa, RICE, 120, '2026-12-01');
  await setPrice(who, beta, RICE, 100, '2026-12-01');
  await setPrice(who, alfa, MILK, 90, '2026-09-01');
}

beforeAll(async () => {
  t = await createTestDb();
  w = await seedMcpWorld(t.db, { clock: () => now });
  await seed({ app: w.h.app, cookie: w.cookies.a }, 'H1');
  await seed({ app: w.hc.app, cookie: w.cookies.c }, 'H2');
}, 120_000);
afterAll(async () => {
  await t.close();
});

type Wh = 'a' | 'b' | 'c';
async function call(who: Wh, args: Record<string, unknown>) {
  const app = who === 'c' ? w.hc.app : w.h.app;
  const c = await connectMcp(app, w.tokens[who]);
  try {
    const res = await c.callTool({ name: 'prices', arguments: args });
    const text = (res.content as { type: string; text?: string }[])
      .map((b) => b.text ?? '')
      .join('');
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // A protocol-level input validation error is plain text.
    }
    return { isError: res.isError === true, text, json: parsed };
  } finally {
    await c.close();
  }
}

describe('prices estimate', () => {
  it('answers with the week, the verdict and one row per store, in one brief line', async () => {
    const r = await call('a', { action: 'estimate' });
    expect(r.isError).toBe(false);
    expect(r.text).not.toContain('\n');
    expect(r.json).toMatchObject({ v: 1, week: '2026-11-30', lines: 3 });
    const rows = r.json.stores as unknown[][];
    expect(rows.map((x) => x[0]).sort()).toEqual(stores('H1'));
    expect(r.json.recheck).toBeGreaterThanOrEqual(2);
    expect(estimateTokens(r.text)).toBeLessThanOrEqual(800);
  });

  it('A and B get byte-identical answers', async () => {
    expect((await call('a', { action: 'estimate' })).text).toBe(
      (await call('b', { action: 'estimate' })).text,
    );
  });

  it('a household with no list gets the empty brief', async () => {
    const empty = await seedEmpty();
    expect(empty).toEqual({ v: 1, week: null, lines: 0 });
  });
});

async function seedEmpty() {
  // A third household is not seeded: use a clock far from the list instead.
  const far = await createTestDb();
  try {
    const world = await seedMcpWorld(far.db, { clock: () => now });
    const c = await connectMcp(world.hc.app, world.tokens.c);
    try {
      return textOf(await c.callTool({ name: 'prices', arguments: { action: 'estimate' } }));
    } finally {
      await c.close();
    }
  } finally {
    await far.close();
  }
}

/** A throwaway household (C of a fresh world) with an MCP caller bound to it. */
async function inFreshWorld(
  fn: (
    who: Who,
    call2: (args: Record<string, unknown>) => Promise<Awaited<ReturnType<typeof call>>>,
    run: { household: string; sql: (q: string) => Promise<unknown[]> },
  ) => Promise<void>,
): Promise<void> {
  const far = await createTestDb();
  try {
    const world = await seedMcpWorld(far.db, { clock: () => now });
    const call2 = async (args: Record<string, unknown>) => {
      const c = await connectMcp(world.hc.app, world.tokens.c);
      try {
        const res = await c.callTool({ name: 'prices', arguments: args });
        const text = (res.content as { type: string; text?: string }[])
          .map((b) => b.text ?? '')
          .join('');
        return {
          isError: res.isError === true,
          text,
          json: JSON.parse(text) as Record<string, unknown>,
        };
      } finally {
        await c.close();
      }
    };
    await fn({ app: world.hc.app, cookie: world.cookies.c }, call2, {
      household: world.ids.h2,
      sql: (q) => far.query(q),
    });
  } finally {
    await far.close();
  }
}

describe('prices stale', () => {
  it('ranks old, missing and unpriced lines, with product names and no ids', async () => {
    const r = await call('a', { action: 'stale' });
    expect(r.isError).toBe(false);
    const items = r.json.items as [
      string,
      string,
      string | null,
      number | null,
      string | null,
      string,
    ][];
    const why = items.map((i) => i[5]);
    expect(why).toContain('old');
    expect(why).toContain('missing');
    expect(why).toContain('unpriced');
    const old = items.find((i) => i[5] === 'old');
    expect(old?.[0]).toBe('Loja H1 Alfa');
    expect(old?.[3]).toBe(90);
    expect(old?.[4]).toBe('2026-09-01');
    expect(items.find((i) => i[5] === 'unpriced')?.[1]).toBe(custom('H1'));
    expect(r.text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(items.length).toBeLessThanOrEqual(5);
  });

  it('store keeps only that store; an unknown store lists the known ones', async () => {
    const only = await call('a', { action: 'stale', store: 'loja h1 alfa' });
    const items = only.json.items as unknown[][];
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) expect(i[0]).toBe('Loja H1 Alfa');
    const bad = await call('a', { action: 'stale', store: 'Nao existe' });
    expect(bad.isError).toBe(true);
    expect(bad.json).toMatchObject({ error: 'unknownStore', known: stores('H1') });
  });

  it('every catalog product name resolves back to its key', async () => {
    const r = await call('a', { action: 'stale' });
    const items = r.json.items as [string, string, ...unknown[]][];
    const names = items.map((i) => i[1]).filter((n) => n !== custom('H1'));
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      const hit = resolveProduct(buildIndex([]), n);
      expect('existing' in hit && [RICE, MILK].includes(hit.existing.key), n).toBe(true);
    }
    const old = items.find((i) => i[5] === 'old');
    const hit = resolveProduct(buildIndex([]), old?.[1] ?? '');
    expect('existing' in hit && hit.existing.key).toBe(MILK);
  });

  it('an unknown store is answered the same without a list', async () => {
    await inFreshWorld(async (who, call2) => {
      const r = await call2({ action: 'stale', store: 'Nao existe' });
      expect(r.isError).toBe(true);
      expect(r.json).toMatchObject({ error: 'unknownStore', known: [] });
      await mkStore(who, 'Loja Solo');
      const s = await call2({ action: 'stale', store: 'Nao existe' });
      expect(s.json).toMatchObject({ error: 'unknownStore', known: ['Loja Solo'] });
      const ok = await call2({ action: 'stale', store: 'loja solo' });
      expect(ok.json).toMatchObject({ items: [], why: 'emptyList' });
    });
  });

  it('says why it is empty: emptyList, noStores, allFresh', async () => {
    await inFreshWorld(async (who, call2) => {
      expect((await call2({ action: 'stale' })).json).toMatchObject({
        items: [],
        why: 'emptyList',
      });
      await addItem(who, 1, RICE, now.getTime());
      expect((await call2({ action: 'stale' })).json).toMatchObject({
        items: [],
        why: 'noStores',
      });
      const id = await mkStore(who, 'Loja Solo');
      await setPrice(who, id, RICE, 100, '2026-12-01');
      expect((await call2({ action: 'stale' })).json).toMatchObject({
        items: [],
        why: 'allFresh',
      });
    });
  });

  it('A and B get byte-identical answers', async () => {
    expect((await call('a', { action: 'stale' })).text).toBe(
      (await call('b', { action: 'stale' })).text,
    );
  });
});

describe('prices stale ordering (AC4)', () => {
  it('lists missing, old and unpriced lines by money at stake, with nothing left over', async () => {
    const r = await call('a', { action: 'stale' });
    const items = r.json.items as unknown[][];
    expect(items.map((i) => [i[0], i[1], i[5]])).toEqual([
      ['Loja H1 Beta', 'Leite meio-gordo', 'missing'],
      ['Loja H1 Alfa', 'Leite meio-gordo', 'old'],
      ['Loja H1 Alfa', custom('H1'), 'unpriced'],
    ]);
    expect(r.json.more).toBeUndefined();
  });

  it('shows at most STALE_LIMIT items and counts the rest in more', async () => {
    await inFreshWorld(async (who, call2) => {
      const shop = await mkStore(who, 'Loja Solo');
      for (let i = 0; i < 7; i++) {
        const key = await mkProduct(who, `Produto sintetico ${String(i)}`);
        await addItem(who, 100 + i, key, now.getTime());
      }
      await addItem(who, 99, RICE, now.getTime());
      await setPrice(who, shop, RICE, 100, '2026-12-01');
      const r = await call2({ action: 'stale' });
      expect((r.json.items as unknown[]).length).toBe(5);
      expect(r.json.more).toBe(2);
    });
  });

  it('does not re-suggest a price recorded within the 30-day cooldown', async () => {
    await inFreshWorld(async (who, call2) => {
      const shop = await mkStore(who, 'Loja Solo');
      await addItem(who, 1, MILK, now.getTime());
      await setPrice(who, shop, MILK, 90, '2026-09-01');
      expect((await call2({ action: 'stale' })).json.items).toHaveLength(1);
      await setPrice(who, shop, MILK, 95, '2026-11-25');
      expect((await call2({ action: 'stale' })).json).toMatchObject({ items: [], why: 'allFresh' });
    });
  });
});

describe('prices estimate and the Compras card (AC3)', () => {
  it('shows the same stores in the same order, with the same verdict', async () => {
    const card = await api(w.h.app, 'GET', '/api/shopping/estimate?start=2026-11-30', {
      cookie: w.cookies.a,
    });
    const body = (await card.json()) as {
      stores: { name: string; priced: number; missing: number }[];
      verdict: { kind: string };
    };
    const r = await call('a', { action: 'estimate' });
    const rows = r.json.stores as [string, unknown, unknown, number, number][];
    expect(rows.map((x) => x[0])).toEqual(body.stores.map((x) => x.name));
    expect(rows.map((x) => [x[3], x[4]])).toEqual(body.stores.map((x) => [x.priced, x.missing]));
    expect(r.json.verdict).toBe(body.verdict.kind);
  });
});

describe('prices current list (AC2)', () => {
  it('falls back to next week when this week has nothing to price', async () => {
    await inFreshWorld(async (who, call2, run) => {
      await mkStore(who, 'Loja Solo');
      const [l] = (await run.sql(
        `insert into shopping_list (household_id, start, rev, generated_at)
         values ('${run.household}', '2026-12-07', 1, '2026-12-01T08:00:00Z') returning id`,
      )) as { id: string }[];
      await run.sql(
        `insert into shopping_item (id, household_id, list_id, item_key, name, aisle, unit, qty, packs, from_meal, uses)
         values ('${uuid(1)}', '${run.household}', '${l?.id ?? ''}', '${RICE}', 'Arroz', 'dryGoods', 'g', 1000, '[]'::jsonb, true, '{}')`,
      );
      expect((await call2({ action: 'estimate' })).json).toMatchObject({
        week: '2026-12-07',
        lines: 1,
      });
      expect((await call2({ action: 'stale' })).json).not.toMatchObject({ why: 'emptyList' });
    });
  });
});

describe('prices input', () => {
  it('store on estimate is badShape at its name', async () => {
    const r = await call('a', { action: 'estimate', store: 'X' });
    expect(r.isError).toBe(true);
    expect(r.json).toMatchObject({
      error: 'invalid',
      issues: [{ code: 'badShape', path: 'store' }],
    });
  });

  it.each(['personId', 'householdId', 'storeId', 'source', 'confidence', 'detail'])(
    'unknown key %s is an input validation error',
    async (k) => {
      const r = await call('a', { action: 'stale', [k]: 'x' });
      expect(r.isError).toBe(true);
      expect(r.text).toContain('Input validation error');
    },
  );

  it.each([
    [{ action: 'estimate', origin: 'web' }, 'origin'],
    [{ action: 'stale', prices: [{}] }, 'prices'],
    [{ action: 'record', prices: [{}] }, 'origin'],
    [{ action: 'record', origin: 'web' }, 'prices'],
    [{ action: 'record', origin: 'web', store: 'X', prices: [{}] }, 'store'],
  ])('a stray or missing argument is badShape at its name: %j', async (args, path) => {
    const r = await call('a', args);
    expect(r.isError).toBe(true);
    expect(r.json).toMatchObject({ error: 'invalid', issues: [{ code: 'badShape', path }] });
  });

  it('prices outside 1 to 20 is an input validation error', async () => {
    const r = await call('a', { action: 'record', origin: 'web', prices: [] });
    expect(r.text).toContain('Input validation error');
    const big = await call('a', {
      action: 'record',
      origin: 'web',
      prices: Array.from({ length: 21 }, () => ({})),
    });
    expect(big.text).toContain('Input validation error');
  });

  it('is idempotent and closed-world, not read-only, within its definition budget', async () => {
    const c = await connectMcp(w.h.app, w.tokens.a);
    try {
      const def = (await c.listTools()).tools.find((x) => x.name === 'prices');
      expect(def?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(estimateTokens(JSON.stringify(def))).toBeLessThanOrEqual(330);
    } finally {
      await c.close();
    }
  });

  it('the MCP capability keys are unchanged', () => {
    expect([...MCP_CAPABILITY_KEYS]).toEqual([
      'scope',
      'own',
      'shared',
      'household',
      'members',
      'transaction',
    ]);
  });
});

describe('prices privacy (twin households)', () => {
  const calls = [
    { action: 'estimate' },
    { action: 'stale' },
    { action: 'stale', store: 'Loja H1 Alfa' },
  ];

  it('C never sees an H1 marker and A never an H2 marker', async () => {
    for (const args of calls) {
      const c = await call('c', args);
      expect(c.text, JSON.stringify(args)).not.toContain('H1');
      const a = await call('a', args);
      expect(a.text, JSON.stringify(args)).not.toContain('H2');
    }
  });

  it('C naming an H1 store gets the same bytes as a never-existing name', async () => {
    const h1 = await call('c', { action: 'stale', store: 'Loja H1 Alfa' });
    const none = await call('c', { action: 'stale', store: 'Loja nunca existiu' });
    expect(h1.isError).toBe(true);
    expect(h1.text).toBe(none.text);
  });

  it('responses carry only allow-listed keys: no person, meal, recipe or plan field', async () => {
    const keys = new Set<string>();
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) {
          keys.add(k);
          walk(x);
        }
    };
    for (const args of calls) walk((await call('a', args)).json);
    expect([...keys].sort()).toEqual(
      [
        'asOf',
        'items',
        'lines',
        'more',
        'reason',
        'recheck',
        'split',
        'stores',
        'v',
        'verdict',
        'week',
        'best',
        'saving',
        'with',
      ]
        .filter((k) => keys.has(k))
        .sort(),
    );
    for (const bad of ['person', 'meal', 'recipe', 'plan', 'id'])
      expect([...keys].some((k) => k.toLowerCase().includes(bad))).toBe(false);
  });
});

// Last: it stamps both households' lists, which the tests above do not expect.
describe('prices never carries the list source stamp (042c review)', () => {
  it('by key or by value, for every action and member', async () => {
    for (const who of [
      { app: w.h.app, cookie: w.cookies.a },
      { app: w.hc.app, cookie: w.cookies.c },
    ]) {
      const res = await api(who.app, 'POST', '/api/shopping/2026-11-30/generate', {
        cookie: who.cookie,
        body: { rev: null },
      });
      expect(res.status).toBe(200);
    }
    const stamps = await t.query<{ source_stamp: string }>(
      'select source_stamp from shopping_list',
    );
    expect(stamps.length).toBe(2);
    for (const args of [{ action: 'estimate' }, { action: 'stale' }])
      for (const who of ['a', 'b', 'c'] as const) {
        const r = await call(who, args);
        expect(r.isError).toBe(false);
        for (const { source_stamp: stamp } of stamps) {
          expect(stamp).toMatch(/^[0-9a-f]{32}$/);
          expect(r.text, JSON.stringify(args)).not.toContain(stamp);
        }
        expect(r.text, JSON.stringify(args)).not.toMatch(/source_?stamp/i);
      }
  });
});
