import { DEFAULT_SHARING } from '@prato/domain';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { seedLinkedHouseholds } from '../http/test/api.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';
import { sql, type SQL } from 'drizzle-orm';
import { person, recipe } from './schema.ts';
import { createProbeTables, TEST_REGISTRY } from './test/probe.ts';
import { scopeForPerson } from './test/scope.ts';
import { PERSON_TABLES, SHARED_TABLES } from './scope.ts';
import {
  createScopedDb,
  type Ops,
  PROD_REGISTRY,
  resolveScope,
  SCOPE_KEYS,
  type Scope,
  type ScopedDb,
  scopedDb,
  ScopeViolation,
} from './scoped.ts';

let t: TestDb;
let ids: Awaited<ReturnType<typeof seedLinkedHouseholds>>['ids'];
let users: Awaited<ReturnType<typeof seedLinkedHouseholds>>['users'];

beforeAll(async () => {
  t = await createTestDb();
  await createProbeTables(t);
  ({ ids, users } = await seedLinkedHouseholds(t.db));
});
afterAll(async () => {
  await t.close();
});

async function probeSdb(personId: string) {
  return createScopedDb(t.db, await scopeForPerson(t.db, personId), TEST_REGISTRY);
}

describe('AC1 resolveScope', () => {
  it('reads personId, householdId and role from person.user_id', async () => {
    expect(await resolveScope(t.db, users.a)).toEqual({
      personId: ids.personA,
      householdId: ids.h1,
      role: 'owner',
    });
    expect(await resolveScope(t.db, users.b)).toEqual({
      personId: ids.personB,
      householdId: ids.h1,
      role: 'partner',
    });
    expect(await resolveScope(t.db, users.c)).toMatchObject({ personId: ids.personC });
  });

  it('returns null for a user without a person', async () => {
    expect(await resolveScope(t.db, '00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('returns a frozen scope', async () => {
    expect(Object.isFrozen(await resolveScope(t.db, users.a))).toBe(true);
  });

  it('a plain object is not assignable to Scope', () => {
    interface Plain {
      personId: string;
      householdId: string;
      role: 'owner';
    }
    expectTypeOf<Plain>().not.toExtend<Scope>();
    expectTypeOf<Scope>().toExtend<{ personId: string; householdId: string }>();
  });
});

describe('AC3 ScopeViolation', () => {
  it.each(SCOPE_KEYS)('insert carrying %s throws before any SQL', async (key) => {
    const sdb = await probeSdb(ids.personA);
    const insert = vi.spyOn(t.db, 'insert');
    const values = { label: 'a', qty: 1, flag: null, [key]: ids.personC };
    const err = await sdb.own.insert('probe_person_item', values).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScopeViolation);
    expect(err).toMatchObject({ code: 'scope_key', table: 'probe_person_item' });
    expect((err as Error).message).toBe('scope_key:probe_person_item');
    expect((err as Error).message).not.toContain(ids.personC);
    expect(insert).not.toHaveBeenCalled();
    insert.mockRestore();
    const [n] = await t.query<{ n: number }>('select count(*)::int as n from probe_person_item');
    expect(n?.n).toBe(0);
  });

  it.each(SCOPE_KEYS)('update set carrying %s throws before any SQL', async (key) => {
    const sdb = await probeSdb(ids.personA);
    const update = vi.spyOn(t.db, 'update');
    await expect(
      sdb.shared.update('probe_household_item', { qty: 2, [key]: ids.h2 }, () => undefined),
    ).rejects.toMatchObject({ code: 'scope_key', table: 'probe_household_item' });
    expect(update).not.toHaveBeenCalled();
    update.mockRestore();
  });

  it('a forged key in a later array element writes nothing', async () => {
    const sdb = await probeSdb(ids.personA);
    await expect(
      sdb.own.insert('probe_person_item', [
        { label: 'a', qty: 1 },
        { label: 'b', qty: 2, ...{ person_id: ids.personB } },
      ]),
    ).rejects.toBeInstanceOf(ScopeViolation);
    const [n] = await t.query<{ n: number }>('select count(*)::int as n from probe_person_item');
    expect(n?.n).toBe(0);
  });

  it('rejects an invalid limit or an unknown orderBy column', async () => {
    const sdb = await probeSdb(ids.personA);
    await expect(sdb.own.select('probe_person_item', { limit: -1 })).rejects.toMatchObject({
      code: 'invalid_query',
    });
    await expect(
      // @ts-expect-error -- unknown column names are rejected at compile time too
      sdb.own.select('probe_person_item', { orderBy: [{ column: 'secret' }] }),
    ).rejects.toMatchObject({ code: 'invalid_query' });
  });
});

describe('own/shared where walk (ADR-051 hardening)', () => {
  type W = (c: Record<string, unknown>, o: Ops) => SQL | undefined;
  /** Forges `sql.raw(text)` from the classes reachable through an `OPS` result (no drizzle import). */
  const forge =
    (text: string): W =>
    (c, o) => {
      const real = o.eq(c.label as never, 'x');
      const SqlClass = real.constructor as new (chunks: unknown[]) => SQL;
      const chunk = real.queryChunks.find(
        (q) => typeof q === 'object' && 'value' in q && Array.isArray(q.value),
      );
      const Chunk = (chunk as object).constructor as new (v: string) => unknown;
      return new SqlClass([new Chunk(text)]);
    };
  const bypasses: [string, W][] = [
    ['a forged StringChunk', forge('true or true')],
    ['a raw template', () => sql`true or true`],
    ['another table column', (_c, o) => o.eq(person.id, ids.personB)],
    ['another registered table scope column', (_c, o) => o.isNotNull(recipe.householdId)],
  ];

  it.each(bypasses)('own.select rejects %s and returns no other member row', async (_l, where) => {
    const a = await probeSdb(ids.personA);
    const b = await probeSdb(ids.personB);
    await b.own.insert('probe_person_item', { label: 'b-secret', qty: 1 });
    try {
      const err = await a.own.select('probe_person_item', { where }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'invalid_query', table: 'probe_person_item' });
      await expect(a.own.count('probe_person_item', where as never)).rejects.toMatchObject({
        code: 'invalid_query',
      });
      await expect(
        a.own.update('probe_person_item', { qty: 9 }, where as never),
      ).rejects.toMatchObject({ code: 'invalid_query' });
      await expect(a.own.delete('probe_person_item', where as never)).rejects.toMatchObject({
        code: 'invalid_query',
      });
      const [row] = await t.query<{ qty: number }>(
        `select qty from probe_person_item where person_id = '${ids.personB}'`,
      );
      expect(row?.qty).toBe(1);
    } finally {
      await b.own.delete('probe_person_item', () => undefined);
    }
  });

  it.each(bypasses)('shared.select rejects %s', async (_l, where) => {
    const c = await probeSdb(ids.personC);
    await expect(c.shared.select('probe_household_item', { where })).rejects.toMatchObject({
      code: 'invalid_query',
    });
  });

  it('every OPS shape on own columns still passes', async () => {
    const a = await probeSdb(ids.personA);
    await a.own.insert('probe_person_item', { label: 'mine', qty: 2, flag: true });
    try {
      const rows = await a.own.select('probe_person_item', {
        where: (c, o) =>
          o.and(
            o.or(o.eq(c.label, 'mine'), o.like(c.label, 'm%')),
            o.not(o.ne(c.qty, 2)),
            o.gte(c.qty, 1),
            o.lte(c.qty, 3),
            o.gt(c.qty, 0),
            o.lt(c.qty, 9),
            o.inArray(c.label, ['mine', 'x']),
            o.isNotNull(c.flag),
            o.or(o.isNull(c.flag), o.eq(c.flag, true)),
          ),
      });
      expect(rows.map((r) => r.label)).toEqual(['mine']);
      expect(await a.own.count('probe_person_item', (c, o) => o.inArray(c.label, []))).toBe(0);
    } finally {
      await a.own.delete('probe_person_item', () => undefined);
    }
  });
});

describe('AC6 registry', () => {
  it('PROD_REGISTRY covers exactly PERSON_TABLES and SHARED_TABLES', () => {
    expect(Object.keys(PROD_REGISTRY.person).sort()).toEqual([...PERSON_TABLES].sort());
    expect(Object.keys(PROD_REGISTRY.shared).sort()).toEqual([...SHARED_TABLES].sort());
  });

  it.each([
    'household',
    'person',
    'household_invite',
    'deploy_target',
    'auth_user',
    'auth_session',
    'auth_account',
    'auth_verification',
    'auth_rate_limit',
    'toString',
    '__proto__',
  ])('%s is unreachable through own and shared', async (name) => {
    const sdb: ScopedDb = scopedDb(t.db, await scopeForPerson(t.db, ids.personA));
    const own = sdb.own as unknown as { select: (n: string) => Promise<unknown> };
    const shared = sdb.shared as unknown as {
      delete: (n: string, w: () => undefined) => Promise<unknown>;
    };
    await expect(own.select(name)).rejects.toMatchObject({ code: 'unknown_table' });
    await expect(shared.delete(name, () => undefined)).rejects.toMatchObject({
      code: 'unknown_table',
    });
  });

  it('table names outside the registry do not typecheck', () => {
    expectTypeOf<Parameters<ScopedDb['own']['select']>[0]>().toEqualTypeOf<
      | 'nutrition_profile'
      | 'person_context'
      | 'plan_rules_version'
      | 'supplement'
      | 'supplement_log'
      | 'week_plan_person'
      | 'body_measurement'
      | 'estimate_profile'
      | 'plan_fit'
      | 'food_prefs'
    >();
    expectTypeOf<Parameters<ScopedDb['shared']['select']>[0]>().toEqualTypeOf<
      | 'recipe'
      | 'household_context'
      | 'week_plan'
      | 'household_product'
      | 'shopping_list'
      | 'shopping_item'
      | 'store'
      | 'store_product'
      | 'price_point'
    >();
  });
});

describe('AC5 projections', () => {
  it('household() is exactly { id, name } of the scope household', async () => {
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, ids.personB));
    expect(await sdb.household()).toEqual({ id: ids.h1, name: 'Casa 1' });
  });

  it('members() lists the household owner first with exact keys', async () => {
    const sharing = DEFAULT_SHARING;
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, ids.personB));
    expect(await sdb.members()).toEqual([
      { id: ids.personA, displayName: 'Pessoa A', role: 'owner', isSelf: false, sharing },
      { id: ids.personB, displayName: 'Pessoa B', role: 'partner', isSelf: true, sharing },
    ]);
    const c = scopedDb(t.db, await scopeForPerson(t.db, ids.personC));
    expect(await c.members()).toEqual([
      { id: ids.personC, displayName: 'Pessoa C', role: 'owner', isSelf: true, sharing },
    ]);
  });
});

describe('transaction', () => {
  it('keeps the scope inside the transaction', async () => {
    const sdb = await probeSdb(ids.personC);
    const rows = await sdb.transaction(async (tx) => {
      expect(tx.scope).toBe(sdb.scope);
      return tx.own.insert('probe_person_item', { label: 'c', qty: 3 });
    });
    expect(rows.map((r) => r.personId)).toEqual([ids.personC]);
    await sdb.own.delete('probe_person_item', () => undefined);
  });
});
