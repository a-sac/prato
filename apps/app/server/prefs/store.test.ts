/**
 * Food-prefs store (spec 028b AC6, AC8): the compare-and-swap loop against PGlite with `ScopedDb`
 * doubles that interleave rival writes, the route's 409, and `ownSensitivities` for A, B and a
 * person without a row. Synthetic data only.
 */
import type { FoodPrefsOp } from '@prato/domain';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DOC_WRITE_RETRIES } from '../db/doc-store.ts';
import { scopedDb, type ScopedDb } from '../db/scoped.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { prefsRoutes } from '../routes/prefs.ts';
import {
  ownAvoidPrefs,
  ownSensitivities,
  readFoodPrefs,
  StoredPrefsInvalid,
  writeFoodPrefsOps,
} from './store.ts';

let t: TestDb;
let ids: SeededHouseholds;

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));
const isFood = (id: string) => id === 'tomate' || id === 'leite-meio-gordo';

const allergy: FoodPrefsOp = { op: 'setSensitivity', id: 'peanuts', level: 'allergy' };
const smallOk: FoodPrefsOp = { op: 'setSensitivity', id: 'lactose', level: 'smallOk' };

type Own = ScopedDb['own'];
/** `sdb` with `own` methods replaced; the rest delegates to the real capability. */
function withOwn(sdb: ScopedDb, patch: Partial<Own>): ScopedDb {
  return { ...sdb, own: { ...sdb.own, ...patch } };
}

async function rows() {
  return t.query<{ person_id: string; doc: unknown; rev: number }>(
    'select person_id, doc, rev from food_prefs order by person_id',
  );
}

describe('writeFoodPrefsOps', () => {
  it('inserts with rev 1, then updates with rev + 1', async () => {
    const a = await sdbOf(ids.personA);
    expect(await writeFoodPrefsOps(a, [allergy], isFood)).toMatchObject({ ok: true, rev: 1 });
    expect(await writeFoodPrefsOps(a, [smallOk], isFood)).toMatchObject({ ok: true, rev: 2 });
    const read = await readFoodPrefs(a);
    expect(read.rev).toBe(2);
    expect(read.prefs.sensitivities).toEqual([
      { id: 'peanuts', level: 'allergy' },
      { id: 'lactose', level: 'smallOk' },
    ]);
  });

  it('reapplies after a rival write between read and update and keeps both ops', async () => {
    const a = await sdbOf(ids.personA);
    await writeFoodPrefsOps(a, [allergy], isFood);
    let calls = 0;
    const racing = withOwn(a, {
      update: async (name, set, where) => {
        if (calls++ === 0) await writeFoodPrefsOps(a, [smallOk], isFood);
        return a.own.update(name, set, where);
      },
    });
    const r = await writeFoodPrefsOps(
      racing,
      [{ op: 'setExcludedFood', foodId: 'tomate', excluded: true }],
      isFood,
    );
    expect(calls).toBe(2);
    expect(r).toMatchObject({ ok: true, rev: 3 });
    const { prefs } = await readFoodPrefs(a);
    expect(prefs.sensitivities.map((s) => s.id)).toEqual(['peanuts', 'lactose']);
    expect(prefs.excludedFoodIds).toEqual(['tomate']);
  });

  it(`gives conflict after ${String(DOC_WRITE_RETRIES + 1)} attempts and writes nothing`, async () => {
    const a = await sdbOf(ids.personA);
    await writeFoodPrefsOps(a, [allergy], isFood);
    const before = await rows();
    let calls = 0;
    const always = withOwn(a, {
      update: () => {
        calls++;
        return Promise.resolve([]);
      },
    });
    expect(await writeFoodPrefsOps(always, [smallOk], isFood)).toEqual({
      ok: false,
      code: 'conflict',
    });
    expect(calls).toBe(DOC_WRITE_RETRIES + 1);
    expect(await rows()).toEqual(before);
  });

  it('the route answers a lost CAS as 409 PREFS_CONFLICT', async () => {
    const a = await sdbOf(ids.personA);
    await writeFoodPrefsOps(a, [allergy], isFood);
    const always = withOwn(a, { update: () => Promise.resolve([]) });
    const app = new Hono<ScopeEnv>();
    app.route(
      '/',
      prefsRoutes({
        requireScope: async (c, next) => {
          c.set('sdb', always);
          await next();
        },
        isFood,
      }),
    );
    const res = await app.request('/ops', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ops: [smallOk] }),
    });
    expect(res.status).toBe(409);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ code: 'PREFS_CONFLICT' });
  });

  it('retries a rival first insert (23505) as an update', async () => {
    const a = await sdbOf(ids.personA);
    let inserts = 0;
    const racing = withOwn(a, {
      insert: async (name, values) => {
        if (inserts++ === 0) await writeFoodPrefsOps(a, [smallOk], isFood);
        return a.own.insert(name, values);
      },
    });
    expect(await writeFoodPrefsOps(racing, [allergy], isFood)).toMatchObject({ ok: true, rev: 2 });
    expect((await rows()).map((r) => r.rev)).toEqual([2]);
  });
});

describe('AC8 ownSensitivities', () => {
  it("returns the caller's own stored ids and levels, never the other member's", async () => {
    const a = await sdbOf(ids.personA);
    const b = await sdbOf(ids.personB);
    await writeFoodPrefsOps(a, [allergy, smallOk], isFood);
    await writeFoodPrefsOps(b, [{ op: 'setSensitivity', id: 'fish', level: 'strict' }], isFood);
    expect(await ownSensitivities(a)).toEqual([
      { id: 'peanuts', level: 'allergy' },
      { id: 'lactose', level: 'smallOk' },
    ]);
    expect(await ownSensitivities(b)).toEqual([{ id: 'fish', level: 'strict' }]);
  });

  it('is [] for a person without a row, and writes nothing', async () => {
    const a = await sdbOf(ids.personA);
    await writeFoodPrefsOps(a, [allergy], isFood);
    expect(await ownSensitivities(await sdbOf(ids.personC))).toEqual([]);
    expect(await ownSensitivities(await sdbOf(ids.personB))).toEqual([]);
    expect((await rows()).map((r) => r.person_id)).toEqual([ids.personA]);
  });

  it('throws StoredPrefsInvalid (codes only) for a stored doc that fails to load', async () => {
    await t.query(`insert into food_prefs (person_id, doc) values ('${ids.personA}', '{"v":2}')`);
    const err = await ownSensitivities(await sdbOf(ids.personA)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoredPrefsInvalid);
    expect((err as StoredPrefsInvalid).codes.length).toBeGreaterThan(0);
  });
});

describe('ownAvoidPrefs (033d badge, 028b)', () => {
  it("returns only the caller's own sensitivities and excluded foods; defaults without a row", async () => {
    const a = await sdbOf(ids.personA);
    await writeFoodPrefsOps(
      a,
      [allergy, smallOk, { op: 'setExcludedFood', foodId: 'tomate', excluded: true }],
      isFood,
    );
    expect(await ownAvoidPrefs(a)).toEqual({
      sensitivities: [
        { id: 'peanuts', level: 'allergy' },
        { id: 'lactose', level: 'smallOk' },
      ],
      excludedFoodIds: ['tomate'],
    });
    expect(await ownAvoidPrefs(await sdbOf(ids.personB))).toEqual({
      sensitivities: [],
      excludedFoodIds: [],
    });
  });
});

describe('a present row whose doc is nullish fails closed (N1)', () => {
  beforeEach(async () => {
    // Test seam: the table's check forbids a non-object doc; drop it to reach the defensive path.
    await t.query('alter table food_prefs drop constraint food_prefs_doc_check');
    await t.query(
      `insert into food_prefs (person_id, doc, rev) values ('${ids.personA}', 'null'::jsonb, 4)`,
    );
  });

  it('every read and write of it throws StoredPrefsInvalid and nothing is written', async () => {
    const a = await sdbOf(ids.personA);
    const before = await rows();
    for (const run of [
      () => readFoodPrefs(a),
      () => writeFoodPrefsOps(a, [allergy], isFood),
      () => ownSensitivities(a),
      () => ownAvoidPrefs(a),
    ])
      expect(await run().catch((e: unknown) => e)).toBeInstanceOf(StoredPrefsInvalid);
    expect(await rows()).toEqual(before);
  });
});
