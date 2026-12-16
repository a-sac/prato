/**
 * Spec 042b: the shopping capability (`sdb.shopping`, ADR-051/091). The stored result of any batch
 * equals the pure model's (`applyListOps`), whatever the order of the ops; rows of another household
 * are never read, written or taken over by an id collision; old rows are purged. Synthetic data.
 */
import { applyListOps, type ListItem, type ListOp } from '@prato/domain';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';
import { scopeForPerson } from './test/scope.ts';
import { scopedDb } from './scoped.ts';
import { snapshotOf } from './shopping.ts';

const NOW = Date.parse('2026-12-02T10:00:00Z');
const DAY = 86_400_000;
const START = '2026-11-30';
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PRODUCT = { name: 'Arroz', aisle: 'dryGoods', unit: 'g' } as const;
const product = (key: string) => (key.startsWith('food:') ? PRODUCT : undefined);

let t: TestDb;
let ids: SeededHouseholds;

beforeAll(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
}, 120_000);
afterAll(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));

async function seedList(household: string, base: number) {
  const [l] = await t.query<{ id: string }>(
    `insert into shopping_list (household_id, start, rev) values ('${household}', '${START}', 1)
     on conflict (household_id, start) do update set rev = 1 returning id`,
  );
  if (!l) throw new Error('no list');
  for (let n = 0; n < 4; n++)
    await t.query(
      `insert into shopping_item (id, household_id, list_id, item_key, name, aisle, unit, qty, from_meal)
       values ('${ID(base + n)}', '${household}', '${l.id}', 'food:item-${String(n)}', 'Item ${String(n)}', 'dryGoods', 'g', 100, true)
       on conflict (id) do nothing`,
    );
}

const modelOf = async (personId: string): Promise<ListItem[]> =>
  [...(await (await sdbOf(personId)).shopping.read()).items].sort((a, b) => (a.id < b.id ? -1 : 1));

describe('shopping.apply', () => {
  it('applies the same final state as the pure model for any order of ops', async () => {
    await seedList(ids.h1, 100);
    await seedList(ids.h2, 200);
    // Slots 0-3 are generated lines; 10-13 are manual items an add op may create.
    const slot = fc.constantFrom(0, 1, 2, 3, 10, 11, 12, 13);
    const reg = fc.record({
      op: fc.constantFrom('check', 'atHome', 'remove' as const),
      n: slot,
      value: fc.boolean(),
      at: fc.integer({ min: 1, max: 4 }),
      key: fc.constant(''),
    });
    const add = fc.record({
      op: fc.constant('add' as const),
      n: slot,
      value: fc.constant(false),
      at: fc.integer({ min: 1, max: 4 }),
      key: fc.constantFrom('food:arroz-cru', 'food:leite', 'food:ovos'),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.oneof(reg, add), { minLength: 1, maxLength: 12 }),
        fc.nat(),
        async (raw, k) => {
          const mk = (base: number): ListOp[] =>
            raw.map((r): ListOp =>
              r.op === 'add'
                ? { op: 'add', id: ID(base + r.n), key: r.key, at: NOW - r.at * 1000 }
                : { op: r.op, id: ID(base + r.n), value: r.value, at: NOW - r.at * 1000 },
            );
          const rotated = (ops: ListOp[]) => [
            ...ops.slice(k % ops.length),
            ...ops.slice(0, k % ops.length),
          ];
          const reset = async (h: string) => {
            await t.query(
              `update shopping_item set checked = false, checked_at = 0, at_home = false, at_home_at = 0,
               removed = false, removed_at = 0 where household_id = '${h}'`,
            );
            await t.query(
              `delete from shopping_item where household_id = '${h}' and list_id is null`,
            );
          };
          await reset(ids.h1);
          await reset(ids.h2);
          const a = await sdbOf(ids.personA);
          const c = await sdbOf(ids.personC);
          const before = await modelOf(ids.personA);
          const expected = applyListOps(before, mk(100), { now: NOW, product });
          await a.shopping.apply(mk(100), { now: NOW, product });
          await c.shopping.apply(rotated(mk(200)).reverse(), { now: NOW, product });
          const regs = (items: readonly ListItem[], base: number) =>
            items
              .map((i) => ({
                n: Number(i.id.slice(-12)) - base,
                checked: [i.checked, i.checkedAt],
                atHome: [i.atHome, i.atHomeAt],
                removed: [i.removed, i.removedAt],
              }))
              .sort((x, y) => x.n - y.n);
          expect(regs(await modelOf(ids.personA), 100)).toEqual(regs(expected.items, 100));
          expect(regs(await modelOf(ids.personC), 200)).toEqual(regs(expected.items, 100));
        },
      ),
      { numRuns: 25, seed: 4242 },
    );
  });

  it('never touches or reveals another household, even for a colliding id', async () => {
    await seedList(ids.h1, 100);
    await seedList(ids.h2, 200);
    const before = await t.query(
      `select * from shopping_item where household_id = '${ids.h2}' order by id`,
    );
    const a = await sdbOf(ids.personA);
    const r = await a.shopping.apply(
      [
        { op: 'check', id: ID(200), value: true, at: NOW },
        { op: 'add', id: ID(200), key: 'food:arroz-cru', at: NOW },
      ],
      { now: NOW, product },
    );
    expect(r).toMatchObject({ applied: 0, ignored: 2, newlyChecked: [] });
    expect(
      await t.query(`select * from shopping_item where household_id = '${ids.h2}' order by id`),
    ).toEqual(before);
    expect((await a.shopping.read()).items.map((i) => i.id)).not.toContain(ID(200));
  });

  it('adds a manual item idempotently and reports newly checked keys', async () => {
    const a = await sdbOf(ids.personA);
    const id = ID(900);
    await a.shopping.apply([{ op: 'add', id, key: 'food:arroz-cru', at: NOW }], {
      now: NOW,
      product,
    });
    const again = await a.shopping.apply([{ op: 'add', id, key: 'food:arroz-cru', at: NOW }], {
      now: NOW,
      product,
    });
    expect(again.applied).toBe(0);
    const first = await a.shopping.apply([{ op: 'check', id, value: true, at: NOW }], {
      now: NOW,
      product,
    });
    expect(first.newlyChecked).toEqual(['food:arroz-cru']);
    const second = await a.shopping.apply([{ op: 'check', id, value: true, at: NOW }], {
      now: NOW,
      product,
    });
    expect(second.newlyChecked).toEqual([]);
    const row = (await a.shopping.read()).items.find((i) => i.id === id);
    expect(row).toMatchObject({ start: null, origins: ['manual'], qty: null, checked: true });
  });

  it('reports an item added and checked in one batch as newly checked', async () => {
    const a = await sdbOf(ids.personA);
    const id = ID(910);
    const r = await a.shopping.apply(
      [
        { op: 'add', id, key: 'food:leite', at: NOW - 1000 },
        { op: 'check', id, value: true, at: NOW },
      ],
      { now: NOW, product },
    );
    expect(r).toMatchObject({ applied: 2, newlyChecked: ['food:leite'] });
    expect((await a.shopping.read()).items.find((i) => i.id === id)).toMatchObject({
      checked: true,
    });
  });

  it('enforces the 300 open manual cap and frees capacity when an item is removed', async () => {
    const a = await sdbOf(ids.personC);
    await t.query(
      `insert into shopping_item (id, household_id, item_key, name, aisle, unit)
       select gen_random_uuid(), '${ids.h2}', 'food:bulk-' || g, 'Bulk', 'dryGoods', 'g'
       from generate_series(1, 300) g`,
    );
    const full = await a.shopping.apply(
      [{ op: 'add', id: ID(920), key: 'food:arroz-cru', at: NOW }],
      {
        now: NOW,
        product,
      },
    );
    expect(full).toMatchObject({ applied: 0, ignored: 1 });
    const [one] = await t.query<{ id: string }>(
      `select id from shopping_item where household_id = '${ids.h2}' and item_key = 'food:bulk-1'`,
    );
    if (!one) throw new Error('no row');
    await a.shopping.apply([{ op: 'remove', id: one.id, value: true, at: NOW }], {
      now: NOW,
      product,
    });
    const freed = await a.shopping.apply(
      [{ op: 'add', id: ID(920), key: 'food:arroz-cru', at: NOW }],
      {
        now: NOW,
        product,
      },
    );
    expect(freed).toMatchObject({ applied: 1, ignored: 0 });
  });

  it('refuses adds at the 600 stored manual rows hard cap, tombstones included', async () => {
    const a = await sdbOf(ids.personC);
    await t.query(`delete from shopping_item where household_id = '${ids.h2}' and list_id is null`);
    await t.query(
      `insert into shopping_item (id, household_id, item_key, name, aisle, unit, removed, removed_at)
       select gen_random_uuid(), '${ids.h2}', 'food:dead-' || g, 'Dead', 'dryGoods', 'g', true, ${String(NOW - DAY)}
       from generate_series(1, 600) g`,
    );
    const r = await a.shopping.apply([{ op: 'add', id: ID(921), key: 'food:arroz-cru', at: NOW }], {
      now: NOW,
      product,
    });
    expect(r).toMatchObject({ applied: 0, ignored: 1 });
    await t.query(`delete from shopping_item where household_id = '${ids.h2}' and list_id is null`);
  });

  it('purges old manual rows and lists older than last week', async () => {
    const a = await sdbOf(ids.personA);
    await t.query(
      `insert into shopping_item (id, household_id, item_key, name, aisle, unit, removed, removed_at)
       values ('${ID(901)}', '${ids.h1}', 'food:old', 'Velho', 'dryGoods', 'g', true, ${String(NOW - 40 * DAY)})`,
    );
    await t.query(
      `insert into shopping_list (household_id, start) values ('${ids.h1}', '2026-10-05')`,
    );
    await a.shopping.apply([{ op: 'check', id: ID(100), value: true, at: NOW }], {
      now: NOW,
      product,
    });
    const read = await a.shopping.read();
    expect(read.items.map((i) => i.id)).not.toContain(ID(901));
    expect(read.lists.map((l) => l.start)).toEqual([START]);
  });
});

describe('schema', () => {
  it('has no column that names a person or member', async () => {
    const cols = await t.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'public' and table_name in ('shopping_list', 'shopping_item')`,
    );
    expect(cols.length).toBeGreaterThan(0);
    expect(cols.filter((c) => /person|member|user|owner|author|by$/.test(c.column_name))).toEqual(
      [],
    );
  });

  it('refuses an item whose list belongs to another household (composite key)', async () => {
    await seedList(ids.h1, 100);
    const [l] = await t.query<{ id: string }>(
      `select id from shopping_list where household_id = '${ids.h1}' limit 1`,
    );
    await expect(
      t.query(
        `insert into shopping_item (household_id, list_id, item_key, name, aisle, unit, qty, from_meal)
         values ('${ids.h2}', '${l?.id ?? ''}', 'food:x', 'X', 'other', 'g', 1, true)`,
      ),
    ).rejects.toThrow();
  });

  it('checks manual and generated shapes', async () => {
    const bad = (cols: string, vals: string) =>
      t.query(
        `insert into shopping_item (household_id, item_key, name, aisle, unit${cols})
         values ('${ids.h1}', 'food:x', 'X', 'other', 'g'${vals})`,
      );
    await expect(bad(', qty', ', 5')).rejects.toThrow();
    await expect(bad(', from_meal', ', true')).rejects.toThrow();
    await expect(bad(', uses', ", '{a}'")).rejects.toThrow();
    await expect(
      t.query(
        `insert into shopping_item (household_id, item_key, name, aisle, unit)
         values ('${ids.h1}', 'arroz', 'X', 'other', 'g')`,
      ),
    ).rejects.toThrow();
  });
});

describe('shopping snapshot and locking', () => {
  it('serialises concurrent batches of one household to the sequential result', async () => {
    await seedList(ids.h1, 100);
    const a = await sdbOf(ids.personA);
    const keys = ['food:lock-a', 'food:lock-b', 'food:lock-c', 'food:lock-d'];
    const batch = (n: number): ListOp[] => [
      { op: 'add', id: ID(300 + n), key: keys[n] ?? 'food:leite', at: NOW },
      { op: 'check', id: ID(300 + n), value: true, at: NOW },
    ];
    const rs = await Promise.all(
      [0, 1, 2, 3].map((n) => a.shopping.apply(batch(n), { now: NOW, product })),
    );
    expect(rs.map((r) => r.applied)).toEqual([2, 2, 2, 2]);
    expect(rs.flatMap((r) => r.newlyChecked).sort()).toEqual([...keys].sort());
    const read = await a.shopping.read();
    const mine = read.items.filter((i) => [300, 301, 302, 303].some((n) => i.id === ID(n)));
    expect(mine.filter((i) => i.checked)).toHaveLength(4);
    await t.query(`delete from shopping_item where household_id = '${ids.h1}' and list_id is null`);
  });

  it('leaves out an item whose list is not in the snapshot instead of showing it as manual', async () => {
    await seedList(ids.h1, 100);
    const a = await sdbOf(ids.personA);
    const [rows] = await Promise.all([
      t.query<{ id: string }>(`select id from shopping_list where household_id = '${ids.h1}'`),
    ]);
    const item = (await t.query(`select * from shopping_item where id = '${ID(100)}'`))[0];
    expect(rows.length).toBeGreaterThan(0);
    expect(item).toBeDefined();
    const row = {
      id: ID(100),
      householdId: ids.h1,
      listId: ID(999),
      itemKey: 'food:item-0',
      name: 'Item 0',
      aisle: 'dryGoods',
      unit: 'g',
      qty: 100,
      packs: [],
      cooked: false,
      toCheck: false,
      uses: [],
      fromMeal: true,
      fromRecurring: false,
      checked: false,
      checkedAt: null,
      atHome: false,
      atHomeAt: null,
      removed: false,
      removedAt: null,
    } as unknown as Parameters<typeof snapshotOf>[1][number];
    expect(snapshotOf([], [row]).items).toEqual([]);
    expect(
      (await a.shopping.read()).items.every((i) => i.start !== null || !i.origins.includes('meal')),
    ).toBe(true);
  });
});
