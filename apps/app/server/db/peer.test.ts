/**
 * Peer read capability (spec 012b "Decided for 012d"). `sdb.peer` is the only read path to the
 * other member's person rows: one statement, gated by the subject's switch at that instant,
 * projected by the table's `FacetMap` under the prefs that statement read, read-only, never another
 * household. Probe tables, one per category, compared with a JS model.
 */
import {
  DEFAULT_SHARING,
  type DietCategory,
  type Facet,
  MEASUREMENT_LEVELS,
  type SharingPrefs,
  trendOf,
  visibleFacets,
} from '@prato/domain';
import { entityKind, Param, type SQL, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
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
import { person } from './schema.ts';
import { PEER_CATEGORY, type PeerCategory, type PeerSpec, PERSON_TABLES } from './scope.ts';
import {
  createScopedDb,
  OPS,
  PEER_DEFAULT_LIMIT,
  PEER_MAX_LIMIT,
  type PeerAccess,
  type PeerTrendOptions,
  PROD_REGISTRY,
  type Scope,
  scopedDb,
  ScopeViolation,
} from './scoped.ts';

const RUNS = { numRuns: 100, seed: 12_014 } as const;

type Who = 'a' | 'b' | 'c';
const WHO: readonly Who[] = ['a', 'b', 'c'];
const ALL_ON = {
  personalMeals: true,
  portions: true,
  plan: true,
  goals: true,
  logs: true,
  supplements: true,
  training: true,
  measurements: 'full',
} as const satisfies SharingPrefs;
const WEIGHT = { series: 'weight' } as const;

let t: TestDb;
let ids: SeededHouseholds;
const scopes = {} as Record<Who, Scope>;

/** Statements drizzle sends while `capture` is set (to inspect the trend SQL). */
let capture: string[] | null = null;

beforeAll(async () => {
  t = await createTestDb({ onQuery: (q) => capture?.push(q) });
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

/** A fixed "now" well after every seeded day (all seeded weeks are completed). */
const NOW = new Date('2026-06-03T10:00:00Z');

function sdb(who: Who, registry: typeof PEER_REGISTRY = PEER_REGISTRY, now: Date = NOW) {
  return createScopedDb(t.db, scopes[who], registry, () => now);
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
  kind: string;
  secret: string;
}

interface Seed {
  owner: Who;
  table: PeerProbeName;
  day: string;
  value: number;
  kind?: string;
}

async function seedRows(rows: readonly Seed[]): Promise<void> {
  await truncatePeerProbes(t);
  for (const r of rows) {
    await t.query(
      `insert into ${r.table} (person_id, day, value, kind) values ('${personOf(r.owner)}', '${r.day}', ${String(r.value)}, '${r.kind ?? 'a'}')`,
    );
  }
}

async function rowsOf(table: PeerProbeName): Promise<ProbeRow[]> {
  return t.query<ProbeRow>(
    `select id, person_id, day::text as day, value, kind, secret from ${table} order by id`,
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

/** The model: whether a trend answers. A series date tagged with another category needs it too. */
function trendShared(table: PeerProbeName, p: SharingPrefs): boolean {
  const category = PEER_PROBES[table].category;
  const list: readonly string[] = typeof category === 'string' ? [category] : category;
  if (!list.includes('measurements') || p.measurements === 'off') return false;
  const dayTag = facetsOf(table).day;
  return (
    dayTag === 'household' || dayTag === 'measurements' || rowsShared(dayTag as DietCategory, p)
  );
}

function facetsOf(table: PeerProbeName): Record<string, Facet | 'household'> {
  const spec = PEER_PROBES[table].spec as PeerSpec<never>;
  if (spec === 'self') throw new Error('self probe has no facets');
  return spec.facets;
}

/** The model projection of a probe row for a viewer under the subject's prefs. */
function projected(table: PeerProbeName, r: ProbeRow, visible: readonly Facet[]) {
  const full: Record<string, unknown> = {
    id: r.id,
    personId: r.person_id,
    day: r.day,
    value: r.value,
    kind: r.kind,
    secret: r.secret,
  };
  const facets = facetsOf(table);
  return Object.fromEntries(
    Object.entries(full).filter(([k]) => {
      const tag = facets[k];
      return tag === 'household' || (tag !== undefined && visible.includes(tag));
    }),
  );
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
    kind: fc.constantFrom('a', 'b'),
  }),
  { maxLength: 12 },
);

describe('PEER_CATEGORY registry', () => {
  it('classifies exactly the person tables', () => {
    expect(Object.keys(PEER_CATEGORY).sort()).toEqual([...PERSON_TABLES].sort());
    expect(PROD_REGISTRY.peer).toBe(PEER_CATEGORY);
  });

  it('keeps nutrition_profile, person_context, plan_rules_version, supplements, weeks and measurements self', () => {
    expect(PEER_CATEGORY.nutrition_profile).toBe('self');
    expect(PEER_CATEGORY.person_context).toBe('self');
    expect(PEER_CATEGORY.plan_rules_version).toBe('self');
    // 025f: no peer view of supplements yet; a spec adding one opens them under `supplements`.
    expect(PEER_CATEGORY.supplement).toBe('self');
    expect(PEER_CATEGORY.supplement_log).toBe('self');
    // 033 (ADR-067): the other member's personal meals and private servings are never read.
    expect(PEER_CATEGORY.week_plan_person).toBe('self');
    // 025b1: measurements and the estimate profile stay private until 025b2 adds a peer view.
    expect(PEER_CATEGORY.body_measurement).toBe('self');
    expect(PEER_CATEGORY.estimate_profile).toBe('self');
    // 025d (ADR-099): the plan-fit document is measurement-grade; peers get only the projection.
    expect(PEER_CATEGORY.plan_fit).toBe('self');
    // 028 (ADR-110): food prefs have no sharing switch.
    expect(PEER_CATEGORY.food_prefs).toBe('self');
  });

  it('production peer reads of every current person table return { shared: false }', async () => {
    await scopedDb(t.db, scopes.a).setSharing(ALL_ON);
    const b = scopedDb(t.db, scopes.b);
    for (const name of PERSON_TABLES) {
      expect(await b.peer.select(name)).toEqual({ shared: false });
      expect(await b.peer.trend(name, WEIGHT)).toEqual({ shared: false });
    }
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

  it('takes no person id: select carries where, orderBy, limit; trend only series and filter', () => {
    type Opts = NonNullable<Parameters<PeerAccess<typeof PEER_REGISTRY.person>['select']>[1]>;
    expectTypeOf<keyof Opts>().toEqualTypeOf<'where' | 'orderBy' | 'limit'>();
    expectTypeOf<keyof PeerTrendOptions>().toEqualTypeOf<'series' | 'filter'>();
  });

  it('rejects shared tables, unknown names and an out-of-range or fractional limit', async () => {
    const b = sdb('b');
    // Runtime names (e.g. from spread MCP input) bypass the static type.
    for (const name of ['recipe', 'person', 'household_context', '__proto__', 'toString']) {
      await expect(b.peer.select(name as PeerProbeName)).rejects.toBeInstanceOf(ScopeViolation);
      await expect(b.peer.trend(name as PeerProbeName, WEIGHT)).rejects.toBeInstanceOf(
        ScopeViolation,
      );
    }
    for (const limit of [0, -1, 1.5, Number.NaN, PEER_MAX_LIMIT + 1]) {
      await expect(b.peer.select('peer_plan', { limit })).rejects.toBeInstanceOf(ScopeViolation);
    }
    await expect(
      b.peer.select('peer_plan', { orderBy: [{ column: 'nope' as never }] }),
    ).rejects.toBeInstanceOf(ScopeViolation);
  });

  it('a self table returns { shared: false } without SQL', async () => {
    const spy = vi.spyOn(t.db, 'select');
    const b = sdb('b');
    expect(await b.peer.select('peer_self')).toEqual({ shared: false });
    expect(await b.peer.trend('peer_self', WEIGHT)).toEqual({ shared: false });
    expect(await b.peer.trend('peer_plan', WEIGHT)).toEqual({ shared: false });
    expect(spy).not.toHaveBeenCalled();
  });

  it('a person table missing from the peer map, or with an unknown category, is self', async () => {
    const missing: Record<string, PeerSpec<never>> = { ...PEER_REGISTRY.peer };
    delete missing.peer_plan;
    const bogus = {
      ...PEER_REGISTRY.peer,
      peer_plan: { category: 'bogus', facets: facetsOf('peer_plan') },
      peer_logs: { category: ['logs', 'bogus'], facets: facetsOf('peer_logs') },
    } as unknown as typeof PEER_REGISTRY.peer;
    await sdb('a').setSharing(ALL_ON);
    await seedRows([
      { owner: 'a', table: 'peer_plan', day: '2026-01-05', value: 1 },
      { owner: 'a', table: 'peer_logs', day: '2026-01-05', value: 1 },
    ]);
    const viaMissing = createScopedDb(t.db, scopes.b, { ...PEER_REGISTRY, peer: missing });
    expect(await viaMissing.peer.select('peer_plan')).toEqual({ shared: false });
    const viaBogus = createScopedDb(t.db, scopes.b, { ...PEER_REGISTRY, peer: bogus });
    expect(await viaBogus.peer.select('peer_plan')).toEqual({ shared: false });
    expect(await viaBogus.peer.select('peer_logs')).toEqual({ shared: false });
    await resetPrefs();
  });
});

describe('peer.select', () => {
  it('returns the subject rows, projected under that statement prefs, iff the category is shared', async () => {
    await fc.assert(
      fc.asyncProperty(arbRows, arbPrefs, arbWho, arbTable, async (rows, prefs, viewer, table) => {
        await seedRows(rows);
        const subject = peerOf(viewer);
        if (subject) await sdb(subject).setSharing(prefs);
        const spy = vi.spyOn(t.db, 'select');
        const got = await sdb(viewer).peer.select(table, {
          orderBy: [{ column: 'id' }],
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
        const visible = visibleFacets(personOf(viewer), personOf(subject), prefs);
        const expected = (await rowsOf(table))
          .filter((r) => r.person_id === personOf(subject))
          .sort((x, y) => (x.id < y.id ? -1 : 1));
        expect(got).toEqual({
          shared: true,
          subjectId: personOf(subject),
          visible,
          rows: expected.map((r) => projected(table, r, visible)),
        });
        // Every returned field is household or a facet visible under the statement's prefs.
        const facets = facetsOf(table);
        if (!got.shared) return;
        for (const r of got.rows) {
          expect(r).not.toHaveProperty('secret');
          for (const k of Object.keys(r)) {
            const tag = facets[k];
            expect(tag === 'household' || (tag !== undefined && visible.includes(tag))).toBe(true);
          }
        }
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
    expect(none).toMatchObject({ shared: true, subjectId: ids.personA, rows: [] });
    await resetPrefs();
  });

  it('limit defaults to 100 and allows at most 500', async () => {
    await truncatePeerProbes(t);
    await t.query(
      `insert into peer_logs (person_id, day, value) select '${ids.personA}', '2026-01-05', g from generate_series(1, ${String(PEER_DEFAULT_LIMIT + 5)}) g`,
    );
    await sdb('a').setSharing({ logs: true });
    const def = await sdb('b').peer.select('peer_logs');
    expect(def.shared && def.rows.length).toBe(PEER_DEFAULT_LIMIT);
    const max = await sdb('b').peer.select('peer_logs', { limit: PEER_MAX_LIMIT });
    expect(max.shared && max.rows.length).toBe(PEER_DEFAULT_LIMIT + 5);
    await resetPrefs();
  });

  it('the registry row predicate is always applied (drafts never leave)', async () => {
    await seedRows([
      { owner: 'a', table: 'peer_plan', day: '2026-01-05', value: -1 },
      { owner: 'a', table: 'peer_plan', day: '2026-01-06', value: 4 },
    ]);
    await sdb('a').setSharing({ plan: true });
    const all = await sdb('b').peer.select('peer_plan');
    expect(all.shared && all.rows.map((r) => r.value)).toEqual([4]);
    const asked = await sdb('b').peer.select('peer_plan', { where: (c, o) => o.lt(c.value, 0) });
    expect(asked).toMatchObject({ shared: true, rows: [] });
    await resetPrefs();
  });

  it('a where or orderBy column needs its own facet shared; a self column throws', async () => {
    await seedRows([{ owner: 'a', table: 'peer_estimate', day: '2026-01-05', value: 7 }]);
    await sdb('a').setSharing({ training: true, measurements: 'off' });
    const b = sdb('b');
    // `value` is measurements-tagged: filtering or ordering on it would be an oracle.
    expect(await b.peer.select('peer_estimate', { where: (c, o) => o.gt(c.value, 5) })).toEqual({
      shared: false,
    });
    expect(
      await b.peer.select('peer_estimate', { orderBy: [{ column: 'value' }], limit: 1 }),
    ).toEqual({ shared: false });
    const byDay = await b.peer.select('peer_estimate', {
      where: (c, o) => o.eq(c.day, '2026-01-05'),
    });
    expect(byDay).toMatchObject({ shared: true, rows: [{ day: '2026-01-05' }] });
    expect(byDay.shared && byDay.rows[0]).not.toHaveProperty('value');
    await expect(
      b.peer.select('peer_estimate', { where: (c, o) => o.eq(c.secret, 'hidden') }),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    await expect(
      b.peer.select('peer_estimate', { orderBy: [{ column: 'secret' }] }),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    await sdb('a').setSharing({ measurements: 'full' });
    const byValue = await b.peer.select('peer_estimate', { where: (c, o) => o.gt(c.value, 5) });
    expect(byValue).toMatchObject({ shared: true, rows: [{ value: 7 }] });
    await resetPrefs();
  });

  it('an unmapped column is dropped and cannot be filtered on', async () => {
    const rest = { ...facetsOf('peer_logs') };
    delete rest.kind;
    const reg = {
      ...PEER_REGISTRY,
      peer: { ...PEER_REGISTRY.peer, peer_logs: { category: 'logs', facets: rest } },
    } as unknown as typeof PEER_REGISTRY;
    await seedRows([{ owner: 'a', table: 'peer_logs', day: '2026-01-05', value: 1 }]);
    await sdb('a').setSharing({ logs: true });
    const b = createScopedDb(t.db, scopes.b, reg);
    const got = await b.peer.select('peer_logs');
    expect(got.shared && got.rows[0]).toEqual({
      id: expect.any(String) as unknown,
      personId: ids.personA,
      day: '2026-01-05',
      value: 1,
    });
    await expect(
      b.peer.select('peer_logs', { where: (c, o) => o.eq(c.kind, 'a') }),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    await resetPrefs();
  });

  it('projects with the prefs read by the same statement, not an earlier members() read', async () => {
    await seedRows([{ owner: 'a', table: 'peer_estimate', day: '2026-01-05', value: 7 }]);
    await sdb('a').setSharing({ measurements: 'full' });
    const before = await sdb('b').members();
    expect(before.find((m) => !m.isSelf)?.sharing.measurements).toBe('full');
    // The subject revokes measurements and opens training between the viewer's two reads.
    await sdb('a').setSharing({ measurements: 'off', training: true });
    const got = await sdb('b').peer.select('peer_estimate');
    expect(got).toMatchObject({ shared: true, rows: [{ day: '2026-01-05' }] });
    if (!got.shared) return;
    expect(got.visible).not.toContain('measurements');
    expect(got.rows[0]).not.toHaveProperty('value');
    await resetPrefs();
  });

  it('a garbage share_measurements value reads as not shared', async () => {
    await seedRows([{ owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 1 }]);
    for (const raw of ['FULL', 'full ', ' full', 'Full', 'trend', 'on', 'true', '']) {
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
        const spy = vi.spyOn(t.db, 'select');
        const got = await sdb(viewer).peer.trend(table, WEIGHT);
        const statements = spy.mock.calls.length;
        spy.mockRestore();
        if (!subject || !trendShared(table, prefs)) {
          expect(got).toEqual({ shared: false });
          return;
        }
        expect(statements).toBe(1);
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

  it('filters only by equality on declared discriminator columns', async () => {
    await seedRows([
      { owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 80, kind: 'a' },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 70, kind: 'a' },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 10, kind: 'b' },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 20, kind: 'b' },
    ]);
    await sdb('a').setSharing({ measurements: 'trend' });
    const b = sdb('b');
    const wk = { fromWeek: '2026-01-05', toWeek: '2026-01-12' };
    expect(await b.peer.trend('peer_measurements', { ...WEIGHT, filter: { kind: 'a' } })).toEqual({
      shared: true,
      subjectId: ids.personA,
      trend: { direction: 'down', ...wk },
    });
    expect(await b.peer.trend('peer_measurements', { ...WEIGHT, filter: { kind: 'b' } })).toEqual({
      shared: true,
      subjectId: ids.personA,
      trend: { direction: 'up', ...wk },
    });
    expect(await b.peer.select('peer_measurements')).toEqual({ shared: false });
    await resetPrefs();
  });

  it('rejects date or value predicates, undeclared series and non-date series with invalid_query', async () => {
    await sdb('a').setSharing({ measurements: 'trend' });
    const b = sdb('b');
    const bad: unknown[] = [
      // A free predicate over the series (the per-day / bisection oracle).
      { ...WEIGHT, where: () => undefined },
      // Arbitrary columns as the series.
      { date: 'day', value: 'value' },
      { ...WEIGHT, date: 'day' },
      { ...WEIGHT, value: 'value' },
      // Discriminator filters on the date or value column, undeclared or non-primitive ones.
      { ...WEIGHT, filter: { day: '2026-01-05' } },
      { ...WEIGHT, filter: { value: 80 } },
      { ...WEIGHT, filter: { secret: 'hidden' } },
      { ...WEIGHT, filter: { id: ids.personA } },
      { ...WEIGHT, filter: { kind: { gte: 'a' } } },
      { ...WEIGHT, filter: { kind: ['a', 'b'] } },
      { ...WEIGHT, filter: { kind: Number.NaN } },
      { ...WEIGHT, filter: 'kind' },
      // Undeclared series, prototype keys, and a declared series whose date is not a date column.
      { series: 'nope' },
      { series: '__proto__' },
      { series: 'toString' },
      { series: 'bad_date' },
      null,
    ];
    for (const opts of bad) {
      await expect(
        b.peer.trend('peer_measurements', opts as PeerTrendOptions),
      ).rejects.toMatchObject({ code: 'invalid_query' });
    }
    await resetPrefs();
  });

  it('cannot trend a column tagged with another category (a training value on a list table)', async () => {
    const facets = { ...facetsOf('peer_estimate'), value: 'training' };
    const reg = {
      ...PEER_REGISTRY,
      peer: {
        ...PEER_REGISTRY.peer,
        peer_estimate: {
          category: ['measurements', 'training'],
          facets,
          series: { weight: { date: 'day', value: 'value' } },
        },
      },
    } as unknown as typeof PEER_REGISTRY;
    await sdb('a').setSharing({ measurements: 'trend' });
    await expect(
      createScopedDb(t.db, scopes.b, reg).peer.trend('peer_estimate', WEIGHT),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    await resetPrefs();
  });

  it('resists oracles: moving days within a week and values at equal weekly means changes nothing', async () => {
    const arbWeekSeries = fc.array(
      fc.record({
        week: fc.integer({ min: 0, max: 5 }),
        days: fc.array(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 4 }),
        mean: fc.integer({ min: 50, max: 120 }),
        spread: fc.integer({ min: 0, max: 20 }),
        kind: fc.constantFrom('a', 'b'),
      }),
      { maxLength: 5 },
    );
    const dayOf = (week: number, d: number) =>
      new Date(Date.UTC(2026, 0, 5 + 7 * week + d)).toISOString().slice(0, 10);
    await sdb('a').setSharing({ measurements: 'trend' });
    await fc.assert(
      fc.asyncProperty(arbWeekSeries, async (series) => {
        // Two datasets, same (week, kind) means: one at the mean on the first listed day, one
        // spread symmetrically around it over other days of the same week.
        const flat: Seed[] = [];
        const spread: Seed[] = [];
        const seen = new Set<string>();
        for (const s of series) {
          const key = `${String(s.week)}:${s.kind}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const base = { owner: 'a' as const, table: 'peer_measurements' as const, kind: s.kind };
          flat.push({ ...base, day: dayOf(s.week, s.days[0] ?? 0), value: s.mean });
          const d1 = s.days[s.days.length - 1] ?? 6;
          spread.push({ ...base, day: dayOf(s.week, d1), value: s.mean - s.spread });
          spread.push({ ...base, day: dayOf(s.week, 6 - d1), value: s.mean + s.spread });
        }
        const calls: PeerTrendOptions[] = [
          WEIGHT,
          { ...WEIGHT, filter: { kind: 'a' } },
          { ...WEIGHT, filter: { kind: 'b' } },
        ];
        const read = async (rows: Seed[]) => {
          await seedRows(rows);
          const out = [];
          for (const c of calls) out.push(await sdb('b').peer.trend('peer_measurements', c));
          return JSON.stringify(out);
        };
        const a = await read(flat);
        expect(await read(spread)).toBe(a);
        for (const r of [...flat, ...spread]) {
          if (new Date(`${r.day}T00:00:00Z`).getUTCDay() !== 1) expect(a).not.toContain(r.day);
        }
      }),
      { ...RUNS, numRuns: 40 },
    );
    await resetPrefs();
  });

  it('a garbage share_measurements value reads as off for trend too', async () => {
    await seedRows([
      { owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 1 },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 2 },
    ]);
    const garbage = ['FULL', 'full ', ' full', 'Trend', 'TREND', '', 'on', 'true'];
    for (const raw of garbage) {
      await t.query(`update person set share_measurements = '${raw}' where id = '${ids.personA}'`);
      expect(await sdb('b').peer.trend('peer_measurements', WEIGHT)).toEqual({ shared: false });
      expect(await sdb('b').peer.trend('peer_estimate', WEIGHT)).toEqual({ shared: false });
    }
    // NULL is not a storable state today; relax the constraint to prove the read fails closed.
    await t.query('alter table person alter column share_measurements drop not null');
    try {
      await t.query(`update person set share_measurements = null where id = '${ids.personA}'`);
      expect(await sdb('b').peer.trend('peer_measurements', WEIGHT)).toEqual({ shared: false });
      expect(await sdb('b').peer.select('peer_measurements')).toEqual({ shared: false });
    } finally {
      await t.query(`update person set share_measurements = 'off' where id = '${ids.personA}'`);
      await t.query('alter table person alter column share_measurements set not null');
    }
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

  it('every read follows the subject prefs at that instant (no field after a revocation)', async () => {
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
              ? await sdb(op.who).peer.trend(op.table, WEIGHT)
              : await sdb(op.who).peer.select(op.table);
            const open =
              subject !== null &&
              (op.trend
                ? trendShared(op.table, model[subject])
                : rowsShared(category, model[subject]));
            expect(got.shared).toBe(open);
            if (got.shared && 'rows' in got && subject) {
              const visible = visibleFacets(personOf(op.who), personOf(subject), model[subject]);
              expect(got.visible).toEqual(visible);
              const facets = facetsOf(op.table);
              for (const r of got.rows) {
                for (const k of Object.keys(r)) {
                  const tag = facets[k];
                  expect(tag === 'household' || (tag !== undefined && visible.includes(tag))).toBe(
                    true,
                  );
                }
              }
            }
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
            if (r.trend) await sdb(r.who).peer.trend(r.table, WEIGHT);
            else await sdb(r.who).peer.select(r.table);
          }
          expect(await snapshot()).toBe(before);
        },
      ),
      { ...RUNS, numRuns: 50 },
    );
    await resetPrefs();
  });

  /** Every probe holds one row of each person, so any cross-household match shows up. */
  async function seedEveryone(): Promise<void> {
    await seedRows(
      PEER_PROBE_NAMES.flatMap((table) =>
        WHO.map((owner, i) => ({ owner, table, day: `2026-01-${String(5 + 7 * i)}`, value: i })),
      ),
    );
  }

  async function readsNothing(viewer: Who): Promise<void> {
    for (const table of PEER_PROBE_NAMES) {
      const rows = await sdb(viewer).peer.select(table);
      const trend = await sdb(viewer).peer.trend(table, WEIGHT);
      expect([viewer, table, rows, trend]).toEqual([
        viewer,
        table,
        { shared: false },
        { shared: false },
      ]);
    }
  }

  it('only A shares: C (another household) reads nothing', async () => {
    await resetPrefs();
    await sdb('a').setSharing(ALL_ON);
    await seedEveryone();
    await readsNothing('c');
    await resetPrefs();
  });

  it('C shares everything and B shares nothing: A and B read nothing', async () => {
    await resetPrefs();
    await sdb('c').setSharing(ALL_ON);
    await seedEveryone();
    await readsNothing('a');
    await readsNothing('b');
    await resetPrefs();
  });

  it('both A and B share: C still reads nothing', async () => {
    await sdb('a').setSharing(ALL_ON);
    await sdb('b').setSharing(ALL_ON);
    await seedEveryone();
    await readsNothing('c');
    await resetPrefs();
  });

  it('more than one other member answers { shared: false } in SQL, whatever the limit', async () => {
    await resetPrefs();
    await sdb('a').setSharing(ALL_ON);
    await seedEveryone();
    await t.query('alter table person drop constraint person_household_role_key');
    try {
      await t.query(
        `insert into person (household_id, role, display_name, share_plan, share_measurements) values ('${ids.h1}', 'partner', 'Pessoa D', true, 'full')`,
      );
      for (const limit of [1, 2, PEER_DEFAULT_LIMIT]) {
        expect(await sdb('b').peer.select('peer_plan', { limit })).toEqual({ shared: false });
      }
      expect(await sdb('b').peer.trend('peer_measurements', WEIGHT)).toEqual({ shared: false });
    } finally {
      await t.query(`delete from person where display_name = 'Pessoa D'`);
      await t.query(
        'alter table person add constraint person_household_role_key unique (household_id, role)',
      );
    }
    expect((await sdb('b').peer.select('peer_plan', { limit: 1 })).shared).toBe(true);
    await resetPrefs();
  });
});

/** The probe registry with one table's peer entry replaced (a malformed or alternative entry). */
function withEntry(table: PeerProbeName, entry: unknown): typeof PEER_REGISTRY {
  const peer: Record<string, unknown> = { ...PEER_REGISTRY.peer, [table]: entry };
  return { ...PEER_REGISTRY, peer } as unknown as typeof PEER_REGISTRY;
}

/** The measurements probe's entry with some facets retagged and, optionally, other series. */
function measurementsWith(
  facets: Record<string, string>,
  series?: Record<string, { date: string; value: string; by?: readonly string[] }>,
): typeof PEER_REGISTRY {
  const base = PEER_PROBES.peer_measurements.spec as object;
  return withEntry('peer_measurements', {
    ...base,
    facets: { ...facetsOf('peer_measurements'), ...facets },
    ...(series ? { series } : {}),
  });
}

async function insertRaw(owner: Who, table: PeerProbeName, day: string, value: string, kind = 'a') {
  await t.query(
    `insert into ${table} (person_id, day, value, kind) values ('${personOf(owner)}', '${day}', ${value}::float8, '${kind}')`,
  );
}

describe('peer.trend: series facets (ADR-062)', () => {
  it('a series value must be tagged measurements: measurementsTrend on a numeric column is invalid_query', async () => {
    const reg = measurementsWith({ value: 'measurementsTrend' });
    await seedRows([
      { owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 80 },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 70 },
    ]);
    for (const level of ['trend', 'full'] as const) {
      await sdb('a').setSharing({ measurements: level });
      const b = sdb('b', reg);
      await expect(b.peer.trend('peer_measurements', WEIGHT)).rejects.toMatchObject({
        code: 'invalid_query',
      });
      // No select at level trend can filter, order or project a raw value tagged that way.
      await expect(
        b.peer.select('peer_measurements', { where: (c, o) => o.gt(c.value, 75) }),
      ).rejects.toMatchObject({ code: 'invalid_query' });
      await expect(
        b.peer.select('peer_measurements', { orderBy: [{ column: 'value' }], limit: 1 }),
      ).rejects.toMatchObject({ code: 'invalid_query' });
      await expect(b.peer.select('peer_measurements')).rejects.toMatchObject({
        code: 'invalid_query',
      });
    }
    await resetPrefs();
  });

  it('measurementsTrend may tag only coarse discriminators, never a date column', async () => {
    await sdb('a').setSharing({ measurements: 'trend', training: true });
    await expect(
      sdb(
        'b',
        withEntry('peer_estimate', {
          ...PEER_PROBES.peer_estimate.spec,
          facets: { ...PEER_PROBES.peer_estimate.spec.facets, day: 'measurementsTrend' },
        }),
      ).peer.select('peer_estimate'),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    // A text discriminator tagged measurementsTrend is accepted and visible at level trend.
    const ok = await sdb(
      'b',
      withEntry('peer_estimate', {
        ...PEER_PROBES.peer_estimate.spec,
        facets: { ...PEER_PROBES.peer_estimate.spec.facets, kind: 'measurementsTrend' },
      }),
    ).peer.select('peer_estimate');
    expect(ok.shared).toBe(true);
    await resetPrefs();
  });

  it('a self-tagged series date is invalid_query', async () => {
    await sdb('a').setSharing({ measurements: 'full' });
    await expect(
      sdb('b', measurementsWith({ day: 'self' })).peer.trend('peer_measurements', WEIGHT),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    await resetPrefs();
  });

  it('a series date tagged with another category needs that category shared (no weeks otherwise)', async () => {
    await seedRows([
      { owner: 'a', table: 'peer_estimate', day: '2026-01-05', value: 80 },
      { owner: 'a', table: 'peer_estimate', day: '2026-01-12', value: 70 },
    ]);
    await sdb('a').setSharing({ measurements: 'trend', training: false });
    expect(await sdb('b').peer.trend('peer_estimate', WEIGHT)).toEqual({ shared: false });
    await sdb('a').setSharing({ training: true });
    expect(await sdb('b').peer.trend('peer_estimate', WEIGHT)).toEqual({
      shared: true,
      subjectId: ids.personA,
      trend: { direction: 'down', fromWeek: '2026-01-05', toWeek: '2026-01-12' },
    });
    await resetPrefs();
  });

  it('a by column tagged with a full-only facet is rejected at every level (no existence oracle)', async () => {
    const reg = measurementsWith({ kind: 'measurements' });
    await seedRows([
      { owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 80, kind: 'a' },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 70, kind: 'a' },
    ]);
    for (const level of ['trend', 'full'] as const) {
      await sdb('a').setSharing({ measurements: level });
      for (const kind of ['a', 'missing']) {
        await expect(
          sdb('b', reg).peer.trend('peer_measurements', { ...WEIGHT, filter: { kind } }),
        ).rejects.toMatchObject({ code: 'invalid_query' });
      }
    }
    // A by column tagged with another diet facet is rejected too.
    await expect(
      sdb('b', measurementsWith({ kind: 'training' })).peer.trend('peer_measurements', {
        ...WEIGHT,
        filter: { kind: 'a' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    // A measurementsTrend discriminator is allowed at level trend.
    await sdb('a').setSharing({ measurements: 'trend' });
    expect(
      await sdb('b', measurementsWith({ kind: 'measurementsTrend' })).peer.trend(
        'peer_measurements',
        { ...WEIGHT, filter: { kind: 'a' } },
      ),
    ).toMatchObject({ shared: true, trend: { direction: 'down' } });
    await resetPrefs();
  });

  it('the series date column is never a by filter, even when tagged household', async () => {
    const reg = measurementsWith(
      { day: 'household' },
      { weight: { date: 'day', value: 'value', by: ['kind', 'day'] } },
    );
    await sdb('a').setSharing({ measurements: 'trend' });
    await expect(
      sdb('b', reg).peer.trend('peer_measurements', { ...WEIGHT, filter: { day: '2026-01-05' } }),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    await resetPrefs();
  });

  it('a numeric series value tagged household or goals is invalid_query', async () => {
    await sdb('a').setSharing({ measurements: 'full', goals: true });
    for (const tag of ['household', 'goals']) {
      await expect(
        sdb('b', measurementsWith({ value: tag })).peer.trend('peer_measurements', WEIGHT),
      ).rejects.toMatchObject({ code: 'invalid_query' });
    }
    await resetPrefs();
  });

  it('a non-numeric series value is invalid_query even when tagged measurements', async () => {
    const reg = measurementsWith(
      { kind: 'measurements' },
      { weight: { date: 'day', value: 'kind' } },
    );
    await sdb('a').setSharing({ measurements: 'full' });
    await expect(sdb('b', reg).peer.trend('peer_measurements', WEIGHT)).rejects.toMatchObject({
      code: 'invalid_query',
    });
    await resetPrefs();
  });

  it('the trend statement returns at most two weekly rows', async () => {
    await seedRows(
      [0, 1, 2, 3].map((w) => ({
        owner: 'a' as const,
        table: 'peer_measurements' as const,
        day: new Date(Date.UTC(2026, 0, 5 + 7 * w)).toISOString().slice(0, 10),
        value: 80 - w,
      })),
    );
    await sdb('a').setSharing({ measurements: 'trend' });
    capture = [];
    try {
      await sdb('b').peer.trend('peer_measurements', WEIGHT);
      const trendSql = capture.filter((q) => q.includes('date_trunc'));
      expect(trendSql).toHaveLength(1);
      expect(trendSql[0]).toMatch(/limit \$\d+$/);
      expect(trendSql[0]).toContain('::timestamp');
    } finally {
      capture = null;
    }
    await resetPrefs();
  });
});

describe('peer.trend: completed weeks only (ADR-062)', () => {
  // The household week of 2026-06-01 (Monday) to 2026-06-07 is the current one.
  const at = (iso: string) => new Date(iso);
  const DOWN = {
    shared: true,
    subjectId: '',
    trend: { direction: 'down', fromWeek: '2026-05-18', toWeek: '2026-05-25' },
  };

  async function seedCompleted(): Promise<void> {
    await seedRows([
      { owner: 'a', table: 'peer_measurements', day: '2026-05-18', value: 80 },
      { owner: 'a', table: 'peer_measurements', day: '2026-05-25', value: 70 },
    ]);
  }

  it('entries in the current week never change the output while it runs, polled any day', async () => {
    await sdb('a').setSharing({ measurements: 'trend' });
    const expected = { ...DOWN, subjectId: ids.personA };
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            day: fc.integer({ min: 0, max: 6 }),
            value: fc.integer({ min: 1, max: 9_999_999 }),
          }),
          { maxLength: 6 },
        ),
        async (current) => {
          await seedCompleted();
          for (const e of current) {
            const day = new Date(Date.UTC(2026, 5, 1 + e.day)).toISOString().slice(0, 10);
            await insertRaw('a', 'peer_measurements', day, String(e.value));
          }
          for (let d = 0; d < 7; d++) {
            for (const hour of ['00:30', '12:00', '21:59']) {
              const now = at(`2026-06-0${String(1 + d)}T${hour}:00Z`);
              expect(
                await sdb('b', PEER_REGISTRY, now).peer.trend('peer_measurements', WEIGHT),
              ).toEqual(expected);
            }
          }
        },
      ),
      { ...RUNS, numRuns: 15 },
    );
    await resetPrefs();
  });

  it('the week boundary is the household (Lisbon) Monday, not UTC', async () => {
    await seedCompleted();
    await insertRaw('a', 'peer_measurements', '2026-06-01', '200');
    await sdb('a').setSharing({ measurements: 'trend' });
    // Sunday 23:30 in Lisbon (summer time, UTC+1): the week of 06-01 is still running.
    expect(
      await sdb('b', PEER_REGISTRY, at('2026-06-07T22:30:00Z')).peer.trend(
        'peer_measurements',
        WEIGHT,
      ),
    ).toEqual({ ...DOWN, subjectId: ids.personA });
    // Monday 00:30 in Lisbon, still Sunday in UTC: the week of 06-01 is now completed.
    expect(
      await sdb('b', PEER_REGISTRY, at('2026-06-07T23:30:00Z')).peer.trend(
        'peer_measurements',
        WEIGHT,
      ),
    ).toEqual({
      shared: true,
      subjectId: ids.personA,
      trend: { direction: 'up', fromWeek: '2026-05-25', toWeek: '2026-06-01' },
    });
    await resetPrefs();
  });
});

describe('peer.trend: excluded and non-finite rows', () => {
  it('rows excluded by the registry predicate never affect a trend', async () => {
    const base: Seed[] = [
      { owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 80 },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 70 },
    ];
    await sdb('a').setSharing({ measurements: 'full' });
    await seedRows(base);
    const clean = await sdb('b').peer.trend('peer_measurements', WEIGHT);
    expect(clean).toMatchObject({ shared: true, trend: { direction: 'down' } });
    // Excluded rows (kind z) at extreme values, in the same and in later weeks.
    await seedRows([
      ...base,
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 9_000_000, kind: 'z' },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-19', value: 1, kind: 'z' },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-26', value: 9_000_000, kind: 'z' },
    ]);
    expect(await sdb('b').peer.trend('peer_measurements', WEIGHT)).toEqual(clean);
    expect(
      await sdb('b').peer.trend('peer_measurements', { ...WEIGHT, filter: { kind: 'z' } }),
    ).toEqual({ shared: true, subjectId: ids.personA, trend: null });
    const rows = await sdb('b').peer.select('peer_measurements');
    expect(rows.shared && rows.rows.map((r) => r.kind)).toEqual(['a', 'a']);
    await resetPrefs();
  });

  it('weekly means ignore NaN and infinite values, as trendOf does', async () => {
    await truncatePeerProbes(t);
    await insertRaw('a', 'peer_measurements', '2026-01-05', '80');
    await insertRaw('a', 'peer_measurements', '2026-01-12', '70');
    await insertRaw('a', 'peer_measurements', '2026-01-13', "'Infinity'");
    await insertRaw('a', 'peer_measurements', '2026-01-14', "'-Infinity'");
    await insertRaw('a', 'peer_measurements', '2026-01-19', "'NaN'");
    await sdb('a').setSharing({ measurements: 'trend' });
    const points = (await rowsOf('peer_measurements')).map((r) => ({
      date: r.day,
      value: r.value,
    }));
    const expected = trendOf(points);
    expect(expected).toEqual({ direction: 'down', fromWeek: '2026-01-05', toWeek: '2026-01-12' });
    expect(await sdb('b').peer.trend('peer_measurements', WEIGHT)).toEqual({
      shared: true,
      subjectId: ids.personA,
      trend: expected,
    });
    await resetPrefs();
  });

  it('weeks do not depend on the session time zone', async () => {
    await seedRows([
      { owner: 'a', table: 'peer_measurements', day: '2026-01-05', value: 80 },
      { owner: 'a', table: 'peer_measurements', day: '2026-01-12', value: 70 },
    ]);
    await sdb('a').setSharing({ measurements: 'trend' });
    const utc = await sdb('b').peer.trend('peer_measurements', WEIGHT);
    try {
      for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        await t.query(`set time zone '${zone}'`);
        expect(await sdb('b').peer.trend('peer_measurements', WEIGHT)).toEqual(utc);
      }
    } finally {
      await t.query(`set time zone 'UTC'`);
    }
    await resetPrefs();
  });
});

describe('peer.select: column gates and where hardening', () => {
  /** peer_logs with `kind` retagged, logs shared: a `kind` predicate needs `tag` visible too. */
  function logsWithKind(tag: string): typeof PEER_REGISTRY {
    return withEntry('peer_logs', {
      ...(PEER_PROBES.peer_logs.spec as object),
      facets: { ...facetsOf('peer_logs'), kind: tag },
    });
  }

  const GATED: readonly [string, Partial<SharingPrefs>, Partial<SharingPrefs>][] = [
    ['mealName', { personalMeals: false }, { personalMeals: true }],
    ['portion', { portions: false }, { portions: true }],
    ['measurementsTrend', { measurements: 'off' }, { measurements: 'trend' }],
  ];

  it('a where or orderBy column tagged mealName, portion or measurementsTrend needs its switch', async () => {
    await seedRows([{ owner: 'a', table: 'peer_logs', day: '2026-01-05', value: 1, kind: 'a' }]);
    for (const [tag, off, on] of GATED) {
      const b = sdb('b', logsWithKind(tag));
      await sdb('a').setSharing({ logs: true, ...off });
      expect(await b.peer.select('peer_logs', { where: (c, o) => o.eq(c.kind, 'a') })).toEqual({
        shared: false,
      });
      expect(await b.peer.select('peer_logs', { orderBy: [{ column: 'kind' }] })).toEqual({
        shared: false,
      });
      // Without the column the category alone answers.
      expect((await b.peer.select('peer_logs')).shared).toBe(true);
      await sdb('a').setSharing(on);
      expect(
        await b.peer.select('peer_logs', { where: (c, o) => o.eq(c.kind, 'a') }),
      ).toMatchObject({ shared: true, rows: [{ kind: 'a' }] });
      expect(await b.peer.select('peer_logs', { orderBy: [{ column: 'kind' }] })).toMatchObject({
        shared: true,
        rows: [{ kind: 'a' }],
      });
      await resetPrefs();
    }
  });

  it('a tag outside the facet set is invalid_query, never ungated', async () => {
    await sdb('a').setSharing({ logs: true });
    await expect(
      sdb('b', logsWithKind('bogus')).peer.select('peer_logs', {
        where: (c, o) => o.eq(c.kind, 'a'),
      }),
    ).rejects.toMatchObject({ code: 'invalid_query' });
    await resetPrefs();
  });

  it('columns reached around the where view are found and rejected', async () => {
    await seedRows([{ owner: 'a', table: 'peer_logs', day: '2026-01-05', value: 1 }]);
    await sdb('a').setSharing({ logs: true });
    const b = sdb('b');
    const bypasses: ((c: Record<string, PgColumn>, o: typeof OPS) => SQL | undefined)[] = [
      // Through the column's table object.
      (c, o) => o.eq(Reflect.get(c.kind?.table ?? {}, 'secret') as PgColumn, 'hidden'),
      // Through a property descriptor (no property read on the view).
      (c, o) => o.eq(Object.getOwnPropertyDescriptor(c, 'secret')?.value as PgColumn, 'hidden'),
      // Another table's column.
      (_c, o) => o.eq(person.shareMeasurements, 'full'),
      // An identifier or a whole table.
      () => sql`${sql.identifier('secret')} = 'hidden'`,
      () => sql`exists (select 1 from ${person})`,
      // Raw and plain template text naming a self column.
      () => sql.raw(`secret = 'hidden'`),
      () => sql`secret = 'hidden'`,
      // A Param wrapping SQL that carries a self column.
      (c) => sql`${new Param(sql`${c.secret}`, c.kind)} = 'hidden'`,
      // Forged chunks claiming to be drizzle entities.
      () => {
        const forgedText = { value: ['secret'], [Symbol.for('drizzle:entityKind')]: 'StringChunk' };
        return { queryChunks: [forgedText], [Symbol.for('drizzle:entityKind')]: 'SQL' } as never;
      },
      () => {
        class Fake {
          static readonly [entityKind] = 'StringChunk';
          value = ['secret = 1'];
        }
        return sql`${new Fake()}`;
      },
      () => sql`${{ value: ['x'], [Symbol.for('drizzle:entityKind')]: 'StringChunk' }}`,
      // A non-plain Param value.
      (c) => sql`${new Param({ toString: () => 'x' }, c.kind)}`,
    ];
    for (const where of bypasses) {
      await expect(b.peer.select('peer_logs', { where })).rejects.toMatchObject({
        code: 'invalid_query',
      });
    }
    await resetPrefs();
  });

  it('every OPS shape still passes the where walk', async () => {
    await seedRows([{ owner: 'a', table: 'peer_logs', day: '2026-01-05', value: 1, kind: 'a' }]);
    await sdb('a').setSharing({ logs: true });
    const b = sdb('b');
    const K = (c: Record<string, PgColumn>, k: string): PgColumn => {
      const col = c[k];
      if (!col) throw new Error(k);
      return col;
    };
    const wheres: ((c: Record<string, PgColumn>, o: typeof OPS) => SQL | undefined)[] = [
      (c, o) =>
        o.and(
          o.eq(K(c, 'kind'), 'a'),
          o.or(o.ne(K(c, 'kind'), 'z'), o.not(o.eq(K(c, 'kind'), 'q'))),
        ),
      (c, o) => o.inArray(K(c, 'kind'), []),
      (c, o) => o.inArray(K(c, 'kind'), ['a', 'b']),
      (c, o) => o.eq(K(c, 'day'), new Date('2026-01-05')),
      (c, o) => o.like(K(c, 'kind'), 'a%'),
      (c, o) => o.isNull(K(c, 'kind')),
      (c, o) => o.isNotNull(K(c, 'kind')),
      (c, o) =>
        o.and(
          o.gt(K(c, 'value'), 0),
          o.gte(K(c, 'value'), 0),
          o.lt(K(c, 'value'), 9),
          o.lte(K(c, 'value'), 9),
        ),
    ];
    for (const where of wheres) {
      expect((await b.peer.select('peer_logs', { where })).shared).toBe(true);
    }
    await resetPrefs();
  });

  it('a by column must be a coarse discriminator type', async () => {
    const reg = measurementsWith(
      { personId: 'household' },
      { weight: { date: 'day', value: 'value', by: ['personId'] } },
    );
    await sdb('a').setSharing({ measurements: 'trend' });
    await expect(sdb('b', reg).peer.trend('peer_measurements', WEIGHT)).rejects.toMatchObject({
      code: 'invalid_query',
    });
    await resetPrefs();
  });

  it('without orderBy rows come back by id, not by insertion order', async () => {
    await seedRows(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
        owner: 'a' as const,
        table: 'peer_logs' as const,
        day: `2026-01-0${String(n)}`,
        value: n,
      })),
    );
    await sdb('a').setSharing({ logs: true });
    const got = await sdb('b').peer.select('peer_logs');
    if (!got.shared) throw new Error('expected rows');
    const gotIds = got.rows.map((r) => String(r.id));
    expect(gotIds).toEqual([...gotIds].sort());
    expect(gotIds).toHaveLength(8);
    await resetPrefs();
  });
});
