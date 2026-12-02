/**
 * Peer read capability (spec 012b "Decided for 012d"). `sdb.peer` is the only read path to the
 * other member's person rows: one statement, gated by the subject's switch at that instant,
 * read-only, never another household. Probe tables, one per category, compared with a JS model.
 */
import {
  DEFAULT_SHARING,
  type DietCategory,
  MEASUREMENT_LEVELS,
  type SharingPrefs,
  trendOf,
} from '@prato/domain';
import fc from 'fast-check';
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import {
  createPeerProbeTables,
  PEER_PROBE_NAMES,
  PEER_PROBES,
  PEER_REGISTRY,
  type PeerProbeName,
  truncatePeerProbes,
} from './test/peer-probe.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';
import { scopeForPerson } from './test/scope.ts';
import { PEER_CATEGORY, type PeerCategory, PERSON_TABLES } from './scope.ts';
import {
  createScopedDb,
  PROD_REGISTRY,
  type PeerAccess,
  type Scope,
  scopedDb,
  ScopeViolation,
} from './scoped.ts';

const RUNS = { numRuns: 100, seed: 12_014 } as const;

type Who = 'a' | 'b' | 'c';
const WHO: readonly Who[] = ['a', 'b', 'c'];

let t: TestDb;
let ids: SeededHouseholds;
const scopes = {} as Record<Who, Scope>;

beforeAll(async () => {
  t = await createTestDb();
  await createPeerProbeTables(t);
  ids = await seedHouseholds(t.db);
  scopes.a = await scopeForPerson(t.db, ids.personA);
  scopes.b = await scopeForPerson(t.db, ids.personB);
  scopes.c = await scopeForPerson(t.db, ids.personC);
  // PGlite cold start plus probe tables and seeding can exceed the default under full-suite load.
}, 120_000);
afterAll(async () => {
  await t.close();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function sdb(who: Who) {
  return createScopedDb(t.db, scopes[who], PEER_REGISTRY);
}

function personOf(who: Who): string {
  return scopes[who].personId;
}

/** The other member of the same household, or none (C lives alone). */
function peerOf(who: Who): Who | null {
  return who === 'a' ? 'b' : who === 'b' ? 'a' : null;
}

async function resetPrefs(): Promise<void> {
  for (const w of WHO) await sdb(w).setSharing({ ...DEFAULT_SHARING });
}

interface ProbeRow {
  id: string;
  person_id: string;
  day: string;
  value: number;
}

async function seedRows(
  rows: readonly { owner: Who; table: PeerProbeName; day: string; value: number }[],
): Promise<void> {
  await truncatePeerProbes(t);
  for (const r of rows) {
    await t.query(
      `insert into ${r.table} (person_id, day, value) values ('${personOf(r.owner)}', '${r.day}', ${String(r.value)})`,
    );
  }
}

async function rowsOf(table: PeerProbeName): Promise<ProbeRow[]> {
  return t.query<ProbeRow>(
    `select id, person_id, day::text as day, value from ${table} order by id`,
  );
}

async function snapshot(): Promise<string> {
  const persons = await t.query('select * from person order by id');
  const probes = await Promise.all(PEER_PROBE_NAMES.map((n) => rowsOf(n)));
  return JSON.stringify({ persons, probes });
}

/** The model: whether `category` is readable as rows under the subject's prefs. */
function rowsShared(category: PeerCategory, p: SharingPrefs): boolean {
  if (category === 'self') return false;
  const list: readonly DietCategory[] = typeof category === 'string' ? [category] : category;
  return list.some((c) => (c === 'measurements' ? p.measurements === 'full' : p[c]));
}

function trendShared(category: PeerCategory, p: SharingPrefs): boolean {
  const list: readonly string[] = typeof category === 'string' ? [category] : category;
  return list.includes('measurements') && p.measurements !== 'off';
}

const arbPrefs: fc.Arbitrary<SharingPrefs> = fc.record({
  personalMeals: fc.boolean(),
  portions: fc.boolean(),
  plan: fc.boolean(),
  goals: fc.boolean(),
  logs: fc.boolean(),
  supplements: fc.boolean(),
  training: fc.boolean(),
  measurements: fc.constantFrom(...MEASUREMENT_LEVELS),
});
const arbPatch: fc.Arbitrary<Partial<SharingPrefs>> = fc
  .record(
    {
      plan: fc.boolean(),
      goals: fc.boolean(),
      logs: fc.boolean(),
      supplements: fc.boolean(),
      training: fc.boolean(),
      measurements: fc.constantFrom(...MEASUREMENT_LEVELS),
    },
    { requiredKeys: [] },
  )
  .filter((p) => Object.keys(p).length > 0);
const arbWho = fc.constantFrom(...WHO);
const arbTable = fc.constantFrom(...PEER_PROBE_NAMES);
const arbDay = fc
  .integer({ min: 0, max: 40 })
  .map((n) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10));
const arbRows = fc.array(
  fc.record({
    owner: arbWho,
    table: arbTable,
    day: arbDay,
    value: fc.integer({ min: 1_000_000, max: 9_999_999 }),
  }),
  { maxLength: 12 },
);

describe('PEER_CATEGORY registry', () => {
  it('classifies exactly the person tables', () => {
    expect(Object.keys(PEER_CATEGORY).sort()).toEqual([...PERSON_TABLES].sort());
    expect(PROD_REGISTRY.peer).toBe(PEER_CATEGORY);
  });

  it('keeps nutrition_profile and person_context self', () => {
    expect(PEER_CATEGORY.nutrition_profile).toBe('self');
    expect(PEER_CATEGORY.person_context).toBe('self');
  });

  it('production peer reads of every current person table return { shared: false }', async () => {
    await scopedDb(t.db, scopes.a).setSharing({
      plan: true,
      goals: true,
      logs: true,
      supplements: true,
      training: true,
      measurements: 'full',
    });
    const b = scopedDb(t.db, scopes.b);
    for (const name of PERSON_TABLES) expect(await b.peer.select(name)).toEqual({ shared: false });
    await resetPrefs();
  });
});

describe('peer is read-only and id-free', () => {
  it('exposes only select and trend', () => {
    expectTypeOf<keyof PeerAccess<typeof PEER_REGISTRY.person>>().toEqualTypeOf<
      'select' | 'trend'
    >();
    expect(Object.keys(sdb('b').peer).sort()).toEqual(['select', 'trend']);
    expect(Object.isFrozen(sdb('b').peer)).toBe(true);
  });

  it('takes no person id: the options carry only where, orderBy and limit', () => {
    type Opts = NonNullable<Parameters<PeerAccess<typeof PEER_REGISTRY.person>['select']>[1]>;
    expectTypeOf<keyof Opts>().toEqualTypeOf<'where' | 'orderBy' | 'limit'>();
  });

  it('rejects shared tables, unknown names and a non-positive or fractional limit', async () => {
    const b = sdb('b');
    // Runtime names (e.g. from spread MCP input) bypass the static type.
    for (const name of ['recipe', 'person', 'household_context', '__proto__', 'toString']) {
      await expect(b.peer.select(name as PeerProbeName)).rejects.toBeInstanceOf(ScopeViolation);
    }
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      await expect(b.peer.select('peer_plan', { limit })).rejects.toBeInstanceOf(ScopeViolation);
    }
    await expect(
      b.peer.select('peer_plan', { orderBy: [{ column: 'nope' as never }] }),
    ).rejects.toBeInstanceOf(ScopeViolation);
    await expect(
      b.peer.trend('peer_measurements', { date: 'nope' as never, value: 'value' }),
    ).rejects.toBeInstanceOf(ScopeViolation);
  });

  it('a self table returns { shared: false } without SQL', async () => {
    const spy = vi.spyOn(t.db, 'select');
    const b = sdb('b');
    expect(await b.peer.select('peer_self')).toEqual({ shared: false });
    expect(await b.peer.trend('peer_self', { date: 'day', value: 'value' })).toEqual({
      shared: false,
    });
    expect(await b.peer.trend('peer_plan', { date: 'day', value: 'value' })).toEqual({
      shared: false,
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it('a person table missing from the peer map is treated as self (fail closed)', async () => {
    const peer: Record<string, PeerCategory> = { ...PEER_REGISTRY.peer };
    delete peer.peer_plan;
    const reg = { ...PEER_REGISTRY, peer };
    await sdb('a').setSharing({ plan: true });
    await seedRows([{ owner: 'a', table: 'peer_plan', day: '2026-01-05', value: 1 }]);
    expect(await createScopedDb(t.db, scopes.b, reg).peer.select('peer_plan')).toEqual({
      shared: false,
    });
    await resetPrefs();
  });
});

describe('peer.select', () => {
  it('returns the subject rows iff the subject shares the category, never another household', async () => {
    await fc.assert(
      fc.asyncProperty(arbRows, arbPrefs, arbWho, arbTable, async (rows, prefs, viewer, table) => {
        await seedRows(rows);
        const subject = peerOf(viewer);
        if (subject) await sdb(subject).setSharing(prefs);
        const spy = vi.spyOn(t.db, 'select');
        const got = await sdb(viewer).peer.select(table, {
          orderBy: [{ column: 'value' }, { column: 'id' }],
        });
        const statements = spy.mock.calls.length;
        spy.mockRestore();
        const category = PEER_PROBES[table].category;
        if (!subject || !rowsShared(category, prefs)) {
          expect(got).toEqual({ shared: false });
          expect(statements).toBeLessThanOrEqual(1);
          return;
        }
        expect(statements).toBe(1);
        const expected = (await rowsOf(table))
          .filter((r) => r.person_id === personOf(subject))
          .sort((x, y) => x.value - y.value || (x.id < y.id ? -1 : 1));
        expect(got).toEqual({
          shared: true,
          subjectId: personOf(subject),
          rows: expected.map((r) => ({
            id: r.id,
            personId: r.person_id,
            day: r.day,
            value: r.value,
          })),
        });
      }),
      RUNS,
    );
    await resetPrefs();
  });

  it('applies where, orderBy and limit to the subject rows only', async () => {
    await seedRows([
      { owner: 'a', table: 'peer_logs', day: '2026-01-05', value: 3 },
      { owner: 'a', table: 'peer_logs', day: '2026-01-06', value: 1 },
      { owner: 'a', table: 'peer_logs', day: '2026-01-07', value: 2 },
      { owner: 'b', table: 'peer_logs', day: '2026-01-05', value: 0 },
      { owner: 'c', table: 'peer_logs', day: '2026-01-05', value: 0 },
    ]);
    await sdb('a').setSharing({ logs: true });
    const got = await sdb('b').peer.select('peer_logs', {
      where: (c, o) => o.gte(c.value, 2),
      orderBy: [{ column: 'value', dir: 'desc' }],
      limit: 1,
    });
    expect(got.shared && got.rows.map((r) => r.value)).toEqual([3]);
    const none = await sdb('b').peer.select('peer_logs', { where: (c, o) => o.gt(c.value, 99) });
    expect(none).toEqual({ shared: true, subjectId: ids.personA, rows: [] });
    await resetPrefs();
  });

  it('a garbage share_measurements value reads as not shared', async () => {
    await seedRows([{ owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 1 }]);
    for (const raw of ['FULL', 'full ', 'trend', '']) {
      await t.query(`update person set share_measurements = '${raw}' where id = '${ids.personA}'`);
      expect(await sdb('b').peer.select('peer_measurements')).toEqual({ shared: false });
    }
    await resetPrefs();
  });
});

describe('peer.trend', () => {
  it('returns trendOf the subject series iff the measurement level is trend or full', async () => {
    await fc.assert(
      fc.asyncProperty(arbRows, arbPrefs, arbWho, arbTable, async (rows, prefs, viewer, table) => {
        await seedRows(rows);
        const subject = peerOf(viewer);
        if (subject) await sdb(subject).setSharing(prefs);
        const got = await sdb(viewer).peer.trend(table, { date: 'day', value: 'value' });
        if (!subject || !trendShared(PEER_PROBES[table].category, prefs)) {
          expect(got).toEqual({ shared: false });
          return;
        }
        const points = (await rowsOf(table))
          .filter((r) => r.person_id === personOf(subject))
          .map((r) => ({ date: r.day, value: r.value }));
        expect(got).toEqual({ shared: true, subjectId: personOf(subject), trend: trendOf(points) });
        expect(Object.keys(got).sort()).toEqual(['shared', 'subjectId', 'trend']);
        const json = JSON.stringify(got);
        for (const r of rows) expect(json).not.toContain(String(r.value));
      }),
      RUNS,
    );
    await resetPrefs();
  });

  it('honours where and reads in one statement', async () => {
    await seedRows([
      { owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 80 },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 70 },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-19', value: 90 },
    ]);
    await sdb('a').setSharing({ measurements: 'trend' });
    const spy = vi.spyOn(t.db, 'select');
    const got = await sdb('b').peer.trend('peer_measurements', {
      date: 'day',
      value: 'value',
      where: (c, o) => o.lt(c.day, '2026-01-19'),
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(got).toEqual({
      shared: true,
      subjectId: ids.personA,
      trend: { direction: 'down', fromWeek: '2026-01-05', toWeek: '2026-01-12' },
    });
    expect(await sdb('b').peer.select('peer_measurements')).toEqual({ shared: false });
    await resetPrefs();
  });
});

describe('revocation and isolation', () => {
  type Op =
    | { kind: 'set'; who: 'a' | 'b'; patch: Partial<SharingPrefs> }
    | { kind: 'read'; who: Who; table: PeerProbeName; trend: boolean };
  const arbOp: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      kind: fc.constant('set' as const),
      who: fc.constantFrom('a' as const, 'b' as const),
      patch: arbPatch,
    }),
    fc.record({
      kind: fc.constant('read' as const),
      who: arbWho,
      table: arbTable,
      trend: fc.boolean(),
    }),
  );

  it('every read follows the subject prefs at that instant (no read after a revocation)', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbRows,
        fc.array(arbOp, { minLength: 1, maxLength: 12 }),
        async (rows, ops) => {
          await resetPrefs();
          await seedRows(rows);
          const model: Record<Who, SharingPrefs> = {
            a: { ...DEFAULT_SHARING },
            b: { ...DEFAULT_SHARING },
            c: { ...DEFAULT_SHARING },
          };
          for (const op of ops) {
            if (op.kind === 'set') {
              await sdb(op.who).setSharing(op.patch);
              model[op.who] = { ...model[op.who], ...op.patch };
              continue;
            }
            const subject = peerOf(op.who);
            const category = PEER_PROBES[op.table].category;
            const got = op.trend
              ? await sdb(op.who).peer.trend(op.table, { date: 'day', value: 'value' })
              : await sdb(op.who).peer.select(op.table);
            const open =
              subject !== null &&
              (op.trend
                ? trendShared(category, model[subject])
                : rowsShared(category, model[subject]));
            expect(got.shared).toBe(open);
          }
        },
      ),
      { ...RUNS, numRuns: 60 },
    );
    await resetPrefs();
  });

  it('no sequence of viewer reads changes any row', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbRows,
        arbPrefs,
        fc.array(fc.record({ who: arbWho, table: arbTable, trend: fc.boolean() }), {
          maxLength: 8,
        }),
        async (rows, prefs, reads) => {
          await seedRows(rows);
          await sdb('a').setSharing(prefs);
          const before = await snapshot();
          for (const r of reads) {
            if (r.trend) await sdb(r.who).peer.trend(r.table, { date: 'day', value: 'value' });
            else await sdb(r.who).peer.select(r.table);
          }
          expect(await snapshot()).toBe(before);
        },
      ),
      { ...RUNS, numRuns: 50 },
    );
    await resetPrefs();
  });

  it('a household of one never matches another household', async () => {
    const all = {
      plan: true,
      goals: true,
      logs: true,
      supplements: true,
      training: true,
      measurements: 'full',
    } as const;
    await sdb('a').setSharing(all);
    await sdb('b').setSharing(all);
    await seedRows(
      PEER_PROBE_NAMES.flatMap((table) => [
        { owner: 'a' as const, table, day: '2026-01-05', value: 1 },
        { owner: 'b' as const, table, day: '2026-01-12', value: 2 },
      ]),
    );
    for (const table of PEER_PROBE_NAMES) {
      expect(await sdb('c').peer.select(table)).toEqual({ shared: false });
      expect(await sdb('c').peer.trend(table, { date: 'day', value: 'value' })).toEqual({
        shared: false,
      });
    }
    await resetPrefs();
  });
});
