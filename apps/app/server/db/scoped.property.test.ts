/**
 * Property suite for the scoping capability (spec 012, P1–P7). One PGlite per file; probe rows are
 * truncated between runs. Every property compares the database with an independent JS model.
 */
import {
  addDays,
  DEFAULT_SHARING,
  MEASUREMENT_LEVELS,
  type SharingPrefs,
  weekdayOf,
} from '@prato/domain';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';
import {
  arbPred,
  arbProbeRow,
  compile,
  matches,
  type Pred,
  type ProbeRow,
  type ProbeWhere,
} from './test/predicates.ts';
import { createProbeTables, TEST_REGISTRY, truncateProbes } from './test/probe.ts';
import { ROW_ARBITRARIES } from './test/row-arbitraries.ts';
import { scopeForPerson } from './test/scope.ts';
import { PERSON_TABLES, SHARED_TABLES } from './scope.ts';
import {
  createScopedDb,
  PROD_REGISTRY,
  SCOPE_KEYS,
  type Scope,
  type ScopedDb,
  scopedDb,
  ScopeViolation,
} from './scoped.ts';
import { sourceStamp } from './weeks.ts';

const RUNS = { numRuns: 100, seed: 12_012 } as const;

type Who = 'a' | 'b' | 'c';
const WHO: readonly Who[] = ['a', 'b', 'c'];
const arbWho = fc.constantFrom(...WHO);

let t: TestDb;
let ids: SeededHouseholds;
const scopes = {} as Record<Who, Scope>;

beforeAll(async () => {
  t = await createTestDb();
  await createProbeTables(t);
  ids = await seedHouseholds(t.db);
  scopes.a = await scopeForPerson(t.db, ids.personA);
  scopes.b = await scopeForPerson(t.db, ids.personB);
  scopes.c = await scopeForPerson(t.db, ids.personC);
});
afterAll(async () => {
  await t.close();
});

interface ProbeOut extends ProbeRow {
  id: string;
}
interface ProbeOrder {
  column: 'qty' | 'id';
  dir?: 'asc' | 'desc';
}
/** One shape over both probe tables, so each property runs unchanged on `own` and `shared`. */
interface ProbeAccess {
  select(opts?: {
    where?: ProbeWhere;
    orderBy?: readonly ProbeOrder[];
    limit?: number;
  }): Promise<ProbeOut[]>;
  insert(values: ProbeRow | readonly ProbeRow[]): Promise<ProbeOut[]>;
  update(set: Partial<ProbeRow>, where: ProbeWhere): Promise<ProbeOut[]>;
  delete(where: ProbeWhere): Promise<ProbeOut[]>;
}

function probe(sdb: ScopedDb<typeof TEST_REGISTRY>, kind: Kind): ProbeAccess {
  if (kind === 'own') {
    const n = 'probe_person_item';
    return {
      select: (o) => sdb.own.select(n, o),
      insert: (v) => sdb.own.insert(n, v),
      update: (set, w) => sdb.own.update(n, set, w),
      delete: (w) => sdb.own.delete(n, w),
    };
  }
  const n = 'probe_household_item';
  return {
    select: (o) => sdb.shared.select(n, o),
    insert: (v) => sdb.shared.insert(n, v),
    update: (set, w) => sdb.shared.update(n, set, w),
    delete: (w) => sdb.shared.delete(n, w),
  };
}

function sdbOf(who: Who, kind: Kind): ProbeAccess {
  return probe(createScopedDb(t.db, scopes[who], TEST_REGISTRY), kind);
}

/** The untyped view P7 needs to loop over every registry name. */
interface GenericAccess {
  select(name: string): Promise<{ id: string }[]>;
  insert(name: string, values: object): Promise<{ id: string }[]>;
  update(name: string, set: object, where: () => undefined): Promise<{ id: string }[]>;
  delete(name: string, where: () => undefined): Promise<{ id: string }[]>;
}

function generic(who: Who, kind: Kind): GenericAccess {
  const sdb = scopedDb(t.db, scopes[who]);
  return kind === 'own' ? sdb.own : sdb.shared;
}

type Kind = 'own' | 'shared';
const KINDS: readonly Kind[] = ['own', 'shared'];
const TABLE = { own: 'probe_person_item', shared: 'probe_household_item' } as const;
const KEY = { own: 'person_id', shared: 'household_id' } as const;

/** The scope value that a row owned by `who` carries for `kind`. */
function keyOf(kind: Kind, who: Who): string {
  return kind === 'own' ? scopes[who].personId : scopes[who].householdId;
}

interface DbRow extends ProbeRow {
  id: string;
  key: string;
}

async function allRows(kind: Kind): Promise<DbRow[]> {
  return t.query<DbRow>(
    `select id, ${KEY[kind]} as key, label, qty, flag from ${TABLE[kind]} order by id`,
  );
}

async function seed(kind: Kind, rows: readonly (ProbeRow & { owner: Who })[]): Promise<DbRow[]> {
  await truncateProbes(t);
  for (const { owner, ...r } of rows) {
    await t.query(
      `insert into ${TABLE[kind]} (${KEY[kind]}, label, qty, flag) values ('${keyOf(kind, owner)}', '${r.label}', ${String(r.qty)}, ${r.flag === null ? 'null' : String(r.flag)})`,
    );
  }
  return allRows(kind);
}

const arbOwnedRows = fc
  .array(fc.record({ owner: arbWho, row: arbProbeRow }), { maxLength: 8 })
  .map((xs) => xs.map(({ owner, row }) => ({ owner, ...row })));
const arbMaybePred = fc.option(arbPred, { nil: undefined });
const arbSet = fc
  .record(
    {
      label: fc.constantFrom('a', 'bb', 'c'),
      qty: fc.integer({ min: -3, max: 3 }),
      flag: fc.option(fc.boolean(), { nil: null }),
    },
    { requiredKeys: [] },
  )
  .filter((s) => Object.keys(s).length > 0);

/** Run `fn` as the probe table of `kind` with a where built from `pred`. */
function whereOf(pred: Pred | undefined) {
  return pred === undefined ? () => undefined : compile(pred);
}

describe.each(KINDS)('%s probe table', (kind) => {
  it('P1 select returns exactly the model filter over the actor scope rows', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbOwnedRows,
        arbWho,
        arbMaybePred,
        fc.option(fc.constantFrom('asc', 'desc' as const), { nil: undefined }),
        fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }),
        async (rows, who, pred, dir, limit) => {
          const seeded = await seed(kind, rows);
          const expected = seeded
            .filter((r) => r.key === keyOf(kind, who) && matches(pred, r))
            .sort((x, y) =>
              dir === undefined
                ? 0
                : (dir === 'asc' ? x.qty - y.qty : y.qty - x.qty) || (x.id < y.id ? -1 : 1),
            );
          const got = await sdbOf(who, kind).select({
            where: whereOf(pred),
            ...(dir === undefined
              ? {}
              : { orderBy: [{ column: 'qty', dir }, { column: 'id' }] as const }),
            ...(limit === undefined ? {} : { limit }),
          });
          const gotIds = got.map((r) => r.id);
          const expIds = expected.map((r) => r.id);
          if (dir !== undefined) {
            expect(gotIds).toEqual(limit === undefined ? expIds : expIds.slice(0, limit));
          } else {
            expect(gotIds.length).toBe(Math.min(limit ?? Infinity, expIds.length));
            for (const id of gotIds) expect(expIds).toContain(id);
            if (limit === undefined) expect([...gotIds].sort()).toEqual([...expIds].sort());
          }
        },
      ),
      RUNS,
    );
  });

  it('P2 update changes only the actor scope matching rows', async () => {
    await fc.assert(
      fc.asyncProperty(arbOwnedRows, arbWho, arbMaybePred, arbSet, async (rows, who, pred, set) => {
        const before = await seed(kind, rows);
        const target = new Set(
          before.filter((r) => r.key === keyOf(kind, who) && matches(pred, r)).map((r) => r.id),
        );
        const returned = await sdbOf(who, kind).update(set, whereOf(pred));
        expect(returned.map((r) => r.id).sort()).toEqual([...target].sort());
        const after = await allRows(kind);
        expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
        for (const [i, r] of after.entries()) {
          const old = before[i];
          if (!old) throw new Error('row count changed');
          expect(r).toEqual(target.has(r.id) ? { ...old, ...set } : old);
        }
      }),
      RUNS,
    );
  });

  it('P3 delete removes only the actor scope matching rows', async () => {
    await fc.assert(
      fc.asyncProperty(arbOwnedRows, arbWho, arbMaybePred, async (rows, who, pred) => {
        const before = await seed(kind, rows);
        const target = before.filter((r) => r.key === keyOf(kind, who) && matches(pred, r));
        const returned = await sdbOf(who, kind).delete(whereOf(pred));
        expect(returned.map((r) => r.id).sort()).toEqual(target.map((r) => r.id).sort());
        const gone = new Set(target.map((r) => r.id));
        expect(await allRows(kind)).toEqual(before.filter((r) => !gone.has(r.id)));
      }),
      RUNS,
    );
  });

  it('P4 insert forces the scope and rejects forged scope keys', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbOwnedRows,
        arbWho,
        fc.array(arbProbeRow, { minLength: 1, maxLength: 4 }),
        fc.option(
          fc.record({
            at: fc.nat(),
            key: fc.constantFrom(...SCOPE_KEYS),
            value: fc.constantFrom(...WHO).map((w) => keyOf(kind, w)),
          }),
          { nil: null },
        ),
        async (rows, who, values, forged) => {
          const before = await seed(kind, rows);
          const payload: Record<string, unknown>[] = values.map((v) => ({ ...v }));
          if (forged) {
            const target = payload[forged.at % payload.length];
            if (target) target[forged.key] = forged.value;
          }
          // A forged key is a runtime input (e.g. spread MCP input), so it bypasses the static type.
          const run = sdbOf(who, kind).insert(payload as unknown as ProbeRow[]);
          if (forged) {
            await expect(run).rejects.toBeInstanceOf(ScopeViolation);
            expect(await allRows(kind)).toEqual(before);
            return;
          }
          const inserted = await run;
          expect(inserted.map((r) => ({ label: r.label, qty: r.qty, flag: r.flag }))).toEqual(
            values,
          );
          const after = await allRows(kind);
          expect(after.length).toBe(before.length + values.length);
          const fresh = after.filter((r) => !before.some((b) => b.id === r.id));
          for (const r of fresh) expect(r.key).toBe(keyOf(kind, who));
        },
      ),
      RUNS,
    );
  });

  it('P6 transactions keep P1–P4 and roll back on throw', async () => {
    const arbOp = fc.oneof(
      fc.record({ op: fc.constant('insert' as const), row: arbProbeRow }),
      fc.record({ op: fc.constant('update' as const), pred: arbMaybePred, set: arbSet }),
      fc.record({ op: fc.constant('delete' as const), pred: arbMaybePred }),
    );
    await fc.assert(
      fc.asyncProperty(
        arbOwnedRows,
        arbWho,
        fc.array(arbOp, { minLength: 1, maxLength: 5 }),
        fc.boolean(),
        async (rows, who, ops, fail) => {
          const before = await seed(kind, rows);
          const mine = keyOf(kind, who);
          let model: (DbRow | (ProbeRow & { id: null; key: string }))[] = [...before];
          const run = createScopedDb(t.db, scopes[who], TEST_REGISTRY).transaction(async (s) => {
            const tx = probe(s, kind);
            for (const o of ops) {
              if (o.op === 'insert') {
                await tx.insert(o.row);
                model.push({ id: null, key: mine, ...o.row });
              } else if (o.op === 'update') {
                await tx.update(o.set, whereOf(o.pred));
                model = model.map((r) =>
                  r.key === mine && matches(o.pred, r) ? { ...r, ...o.set } : r,
                );
              } else {
                await tx.delete(whereOf(o.pred));
                model = model.filter((r) => !(r.key === mine && matches(o.pred, r)));
              }
              const seen = await tx.select();
              expect(seen.length).toBe(model.filter((r) => r.key === mine).length);
            }
            if (fail) throw new Error('rollback');
          });
          if (fail) {
            await expect(run).rejects.toThrow('rollback');
            expect(await allRows(kind)).toEqual(before);
            return;
          }
          await run;
          const after = await allRows(kind);
          const others = (rs: readonly { key: string }[]) => rs.filter((r) => r.key !== mine);
          expect(others(after)).toEqual(others(before));
          const norm = (rs: readonly (ProbeRow & { key: string })[]) =>
            rs
              .filter((r) => r.key === mine)
              .map((r) => `${r.label}|${String(r.qty)}|${String(r.flag)}`)
              .sort();
          expect(norm(after)).toEqual(norm(model));
        },
      ),
      { ...RUNS, numRuns: 100 },
    );
  });
});

describe('P5 projections', () => {
  it('members() and household() stay inside the actor household with exact keys', async () => {
    const household = { a: ids.h1, b: ids.h1, c: ids.h2 };
    const people = {
      a: [ids.personA, ids.personB],
      b: [ids.personA, ids.personB],
      c: [ids.personC],
    };
    await fc.assert(
      fc.asyncProperty(arbWho, async (who) => {
        const sdb = scopedDb(t.db, scopes[who]);
        const h = await sdb.household();
        expect(Object.keys(h).sort()).toEqual(['id', 'name']);
        expect(h.id).toBe(household[who]);
        const members = await sdb.members();
        expect(members.map((m) => m.id).sort()).toEqual([...people[who]].sort());
        expect(members[0]?.role).toBe('owner');
        for (const m of members) {
          expect(Object.keys(m).sort()).toEqual(['displayName', 'id', 'isSelf', 'role', 'sharing']);
          expect(Object.keys(m.sharing).sort()).toEqual(Object.keys(DEFAULT_SHARING).sort());
          expect(m.isSelf).toBe(m.id === scopes[who].personId);
        }
      }),
      RUNS,
    );
  });
});

describe('P7 every production scoped table', () => {
  const tables = [
    ...PERSON_TABLES.map((name) => ({ name, kind: 'own' as const })),
    ...SHARED_TABLES.map((name) => ({ name, kind: 'shared' as const })),
  ];

  it('covers every PERSON_TABLES and SHARED_TABLES entry', () => {
    expect(tables.map((g) => g.name).sort()).toEqual(
      [...Object.keys(PROD_REGISTRY.person), ...Object.keys(PROD_REGISTRY.shared)].sort(),
    );
  });

  it.each(tables)(
    '$name: select, update, delete and insert stay in scope',
    async ({ name, kind }) => {
      const arb = ROW_ARBITRARIES[name];
      const key = kind === 'own' ? 'person_id' : 'household_id';
      const snapshot = async () =>
        t.query<{ id: string; key: string; row: unknown }>(
          `select id, ${key} as key, to_jsonb(x) as row from ${name} x order by id`,
        );
      // Owners: one per distinct scope value, so unique-per-scope constraints hold.
      const owners: readonly Who[] = kind === 'own' ? WHO : ['a', 'c'];
      await fc.assert(
        fc.asyncProperty(
          fc.tuple(...owners.map(() => fc.array(arb.insert, { maxLength: arb.maxPerScope ?? 3 }))),
          arbWho,
          arb.update,
          fc.constantFrom(...SCOPE_KEYS),
          fc.constantFrom('select', 'update', 'delete', 'insert' as const),
          async (perOwner, who, set, forgedKey, op) => {
            await t.query(`delete from ${name}`);
            for (const [i, values] of perOwner.entries()) {
              const owner = owners[i];
              if (owner && values.length > 0) {
                const parent = (await arb.parentFor?.(t, keyOf(kind, owner))) ?? {};
                await generic(owner, kind).insert(
                  name,
                  values.map((v) => ({ ...v, ...parent })),
                );
              }
            }
            const before = await snapshot();
            const mine = keyOf(kind, who);
            const ownIds = before
              .filter((r) => r.key === mine)
              .map((r) => r.id)
              .sort();
            const sdb = generic(who, kind);
            const others = (rs: typeof before) => rs.filter((r) => r.key !== mine);
            if (op === 'select') {
              expect((await sdb.select(name)).map((r) => r.id).sort()).toEqual(ownIds);
            } else if (op === 'update') {
              const rows = await sdb.update(name, set, () => undefined);
              expect(rows.map((r) => r.id).sort()).toEqual(ownIds);
              expect(others(await snapshot())).toEqual(others(before));
            } else if (op === 'delete') {
              const rows = await sdb.delete(name, () => undefined);
              expect(rows.map((r) => r.id).sort()).toEqual(ownIds);
              expect(await snapshot()).toEqual(others(before));
            } else {
              const forged = {
                ...fc.sample(arb.insert, { numRuns: 1, seed: 1 })[0],
                [forgedKey]: keyOf(kind, 'c'),
              };
              await expect(sdb.insert(name, forged)).rejects.toBeInstanceOf(ScopeViolation);
              expect(await snapshot()).toEqual(before);
            }
          },
        ),
        RUNS,
      );
    },
  );
});

const arbPatch: fc.Arbitrary<Partial<SharingPrefs>> = fc
  .record(
    {
      personalMeals: fc.boolean(),
      portions: fc.boolean(),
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

const SHARING_COLS = [
  'share_personal_meals',
  'share_portions',
  'share_plan',
  'share_goals',
  'share_logs',
  'share_supplements',
  'share_training',
  'share_measurements',
];

/** person and household rows as JSON keyed by id. */
async function personAndHousehold(): Promise<Map<string, Record<string, unknown>>> {
  const r = await t.query<{ id: string; r: Record<string, unknown> }>(
    `select id, to_jsonb(p) as r from person p union all select id, to_jsonb(h) from household h`,
  );
  return new Map(r.map((x) => [x.id, x.r]));
}

function changedCols(
  before: Map<string, Record<string, unknown>>,
  after: Map<string, Record<string, unknown>>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [id, b] of before) {
    const a = after.get(id) ?? {};
    const cols = Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    if (cols.length > 0) out[id] = cols;
  }
  return out;
}

async function resetSharing() {
  await t.query(
    `update person set share_personal_meals = true, share_portions = true, share_plan = false,
       share_goals = false, share_logs = false, share_supplements = false,
       share_training = false, share_measurements = 'off'`,
  );
  await t.query(
    `update household set name = case when id = '${ids.h1}' then 'Casa 1' else 'Casa 2' end`,
  );
}

const sharingCols = async (personId: string) =>
  JSON.stringify(
    await t.query(`select ${SHARING_COLS.join(', ')} from person where id = '${personId}'`),
  );

describe('P8 own switches only', () => {
  it('setSharing changes only the actor row, only sharing columns and updated_at', async () => {
    await fc.assert(
      fc.asyncProperty(arbWho, arbPatch, async (who, patch) => {
        await resetSharing();
        const before = await personAndHousehold();
        const got = await scopedDb(t.db, scopes[who]).setSharing(patch);
        expect(got).toEqual({ ...DEFAULT_SHARING, ...patch });
        const changed = changedCols(before, await personAndHousehold());
        for (const [id, cols] of Object.entries(changed)) {
          expect(id).toBe(scopes[who].personId);
          for (const c of cols) expect([...SHARING_COLS, 'updated_at']).toContain(c);
        }
      }),
      RUNS,
    );
  });

  it('setSharing rejects an invalid patch before any SQL', async () => {
    const sdb = scopedDb(t.db, scopes.a);
    const before = await personAndHousehold();
    for (const bad of [{}, { plan: 'yes' }, { measurements: 'all' }]) {
      await expect(sdb.setSharing(bad as never)).rejects.toBeInstanceOf(ScopeViolation);
    }
    expect(changedCols(before, await personAndHousehold())).toEqual({});
  });

  it("no sequence of another member's ScopedDb calls changes the subject's switches", async () => {
    const arbOp = fc.oneof(
      fc.record({ op: fc.constant('setSharing' as const), patch: arbPatch }),
      fc.record({
        op: fc.constant('rename' as const),
        name: fc.option(fc.constantFrom('Nova', ' X ', ''), { nil: null }),
      }),
      fc.record({ op: fc.constant('members' as const) }),
      fc.record({ op: fc.constant('household' as const) }),
      fc.record({
        op: fc.constant('insert' as const),
        kind: fc.constantFrom(...KINDS),
        row: arbProbeRow,
      }),
      fc.record({
        op: fc.constant('update' as const),
        kind: fc.constantFrom(...KINDS),
        pred: arbMaybePred,
        set: arbSet,
      }),
      fc.record({
        op: fc.constant('delete' as const),
        kind: fc.constantFrom(...KINDS),
        pred: arbMaybePred,
      }),
    );
    await fc.assert(
      fc.asyncProperty(
        arbWho,
        arbWho,
        arbPatch,
        fc.array(arbOp, { minLength: 1, maxLength: 6 }),
        fc.boolean(),
        async (x, y, initial, ops, inTx) => {
          fc.pre(x !== y);
          await resetSharing();
          await truncateProbes(t);
          await scopedDb(t.db, scopes[x]).setSharing(initial);
          const before = await sharingCols(scopes[x].personId);
          const run = async (sdb: ScopedDb<typeof TEST_REGISTRY>) => {
            for (const o of ops) {
              if (o.op === 'setSharing') await sdb.setSharing(o.patch);
              else if (o.op === 'rename') await sdb.renameHousehold(o.name);
              else if (o.op === 'members') await sdb.members();
              else if (o.op === 'household') await sdb.household();
              else if (o.op === 'insert') await probe(sdb, o.kind).insert(o.row);
              else if (o.op === 'update') await probe(sdb, o.kind).update(o.set, whereOf(o.pred));
              else await probe(sdb, o.kind).delete(whereOf(o.pred));
            }
          };
          const sdb = createScopedDb(t.db, scopes[y], TEST_REGISTRY);
          await (inTx ? sdb.transaction(run) : run(sdb));
          expect(await sharingCols(scopes[x].personId)).toBe(before);
        },
      ),
      RUNS,
    );
  });
});

describe('031b own portion only', () => {
  const PREFS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  it('setPortionPref changes only the actor row, only portion_scale and updated_at', async () => {
    await fc.assert(
      fc.asyncProperty(arbWho, fc.constantFrom(...PREFS), async (who, scale) => {
        await resetSharing();
        const before = await personAndHousehold();
        const sdb = scopedDb(t.db, scopes[who]);
        expect(await sdb.setPortionPref({ scale })).toEqual({ scale });
        expect(await sdb.portionPref()).toEqual({ scale });
        const changed = changedCols(before, await personAndHousehold());
        for (const [id, cols] of Object.entries(changed)) {
          expect(id).toBe(scopes[who].personId);
          for (const c of cols) expect(['portion_scale', 'updated_at']).toContain(c);
        }
      }),
      RUNS,
    );
  });

  it('setPortionPref rejects an invalid pref before any SQL', async () => {
    const sdb = scopedDb(t.db, scopes.a);
    const before = await personAndHousehold();
    for (const bad of [{ scale: 3 }, { scale: 1.1 }, { scale: Number.NaN }, {}, { scale: '1' }]) {
      await expect(sdb.setPortionPref(bad as never)).rejects.toBeInstanceOf(ScopeViolation);
    }
    expect(changedCols(before, await personAndHousehold())).toEqual({});
  });
});

describe('032b own leftover preference only', () => {
  it('setLeftoverPref changes only the actor row, only eats_leftovers and updated_at', async () => {
    await fc.assert(
      fc.asyncProperty(arbWho, fc.boolean(), async (who, eatsLeftovers) => {
        await resetSharing();
        const before = await personAndHousehold();
        const sdb = scopedDb(t.db, scopes[who]);
        expect(await sdb.setLeftoverPref({ eatsLeftovers })).toEqual({ eatsLeftovers });
        expect(await sdb.leftoverPref()).toEqual({ eatsLeftovers });
        const changed = changedCols(before, await personAndHousehold());
        for (const [id, cols] of Object.entries(changed)) {
          expect(id).toBe(scopes[who].personId);
          for (const c of cols) expect(['eats_leftovers', 'updated_at']).toContain(c);
        }
      }),
      RUNS,
    );
  });

  it('setLeftoverPref rejects an invalid pref before any SQL', async () => {
    const sdb = scopedDb(t.db, scopes.a);
    const before = await personAndHousehold();
    for (const bad of [{ eatsLeftovers: 1 }, {}, { eatsLeftovers: 'true' }, { x: true }]) {
      await expect(sdb.setLeftoverPref(bad as never)).rejects.toBeInstanceOf(ScopeViolation);
    }
    expect(changedCols(before, await personAndHousehold())).toEqual({});
  });
});

describe('P9 renameHousehold', () => {
  it('writes nothing for a partner and only the own household for an owner', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbWho,
        fc.option(fc.constantFrom('Nova', '  Casa  ', '   ', 'x'.repeat(81)), { nil: null }),
        async (who, name) => {
          await resetSharing();
          const before = await personAndHousehold();
          const r = await scopedDb(t.db, scopes[who]).renameHousehold(name);
          const changed = changedCols(before, await personAndHousehold());
          if (scopes[who].role === 'partner') {
            expect(r).toEqual({ ok: false, code: 'FORBIDDEN_ROLE' });
            expect(changed).toEqual({});
            return;
          }
          if (name !== null && name.length > 80) {
            expect(r).toEqual({ ok: false, code: 'INVALID_HOUSEHOLD_NAME' });
            expect(changed).toEqual({});
            return;
          }
          const expected = name === null || name.trim() === '' ? null : name.trim();
          expect(r).toEqual({ ok: true, value: { id: scopes[who].householdId, name: expected } });
          for (const id of Object.keys(changed)) expect(id).toBe(scopes[who].householdId);
        },
      ),
      RUNS,
    );
  });
});

describe('P10 revocation', () => {
  it("every read of the other member's prefs equals the patches applied so far", async () => {
    const arbStep = fc.oneof(
      fc.record({ op: fc.constant('set' as const), patch: arbPatch }),
      fc.record({ op: fc.constant('read' as const) }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<[Who, Who]>(['a', 'b'], ['b', 'a']),
        fc.array(arbStep, { minLength: 1, maxLength: 10 }),
        async ([x, y], steps) => {
          await resetSharing();
          let model: SharingPrefs = { ...DEFAULT_SHARING };
          for (const s of steps) {
            if (s.op === 'set') {
              // A fresh capability per request, as the app builds one per request.
              await scopedDb(t.db, scopes[x]).setSharing(s.patch);
              model = { ...model, ...s.patch };
            } else {
              const members = await scopedDb(t.db, scopes[y]).members();
              expect(members.find((m) => m.id === scopes[x].personId)?.sharing).toEqual(model);
            }
          }
        },
      ),
      RUNS,
    );
  });
});

describe('P11 weekPlanning grocery reads (042c, ADR-051)', () => {
  const S = '2027-02-01';
  const ctx = {
    attendance: {},
    diners: [],
    lunchboxes: [],
    out: [],
    cook: null,
    minutes: 0,
    quick: false,
  };
  /** A valid household doc with no cells (nobody home). */
  const householdDoc = JSON.stringify({
    v: 1,
    start: S,
    seed: 0,
    days: [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const date = addDays(S, i);
      return {
        date,
        weekday: weekdayOf(date),
        holiday: false,
        away: false,
        meals: { lunch: ctx, dinner: ctx },
      };
    }),
    meals: [],
    servings: [],
    relaxed: [],
    stats: { cells: 0, filled: 0, known: 0, newDistinct: 0 },
    approvedBy: [],
    approvedAt: null,
  });
  const personDoc = (who: Who) => {
    const date = addDays(S, 1);
    return JSON.stringify({
      v: 1,
      meals: [
        {
          key: `${date}:breakfast:${scopes[who].personId}`,
          date,
          slot: 'breakfast',
          recipeId: `r-${who}`,
          scale: 1,
          items: [],
          gaps: [],
          fit: null,
          why: [],
        },
      ],
      servings: [],
      ruleShort: [],
    });
  };
  type House = 'h1' | 'h2';
  const houseOf = (who: Who): House => (who === 'c' ? 'h2' : 'h1');
  /** Members of each household in membership order (owner first). */
  const MEMBERS: Record<House, readonly Who[]> = { h1: ['a', 'b'], h2: ['c'] };
  const arbRev = fc.integer({ min: 0, max: 50 });
  // Each person's row may sit on either household's week (a stray row models a member who left).
  const arbPersonRow = fc.option(
    fc.record({ on: fc.constantFrom<House>('h1', 'h2'), rev: arbRev }),
    {
      nil: null,
    },
  );

  it('read only the actor household week and its members rows, never serialisable, never writing', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          h1: fc.option(arbRev, { nil: null }),
          h2: fc.option(arbRev, { nil: null }),
        }),
        fc.record({ a: arbPersonRow, b: arbPersonRow, c: arbPersonRow }),
        async (weeks, rows) => {
          await t.query(`delete from week_plan where start = '${S}'`);
          const weekId: Partial<Record<House, string>> = {};
          for (const h of ['h1', 'h2'] as const) {
            const rev = weeks[h];
            if (rev === null) continue;
            const [w] = await t.query<{ id: string }>(
              `insert into week_plan (household_id, start, doc, rev)
               values ('${ids[h]}', '${S}', '${householdDoc}'::jsonb, ${String(rev)}) returning id`,
            );
            weekId[h] = w?.id ?? '';
          }
          for (const who of WHO) {
            const r = rows[who];
            const id = r === null ? undefined : weekId[r.on];
            if (r === null || id === undefined) continue;
            await t.query(
              `insert into week_plan_person (person_id, week_plan_id, doc, rev)
               values ('${scopes[who].personId}', '${id}', '${personDoc(who)}'::jsonb, ${String(r.rev)})`,
            );
          }
          const snapshot = () =>
            t.query(
              `select to_jsonb(w) as w from week_plan w union all
               select to_jsonb(p) from week_plan_person p order by 1`,
            );
          const before = await snapshot();

          for (const who of WHO) {
            const h = houseOf(who);
            const sdb = scopedDb(t.db, scopes[who]);
            const g = await sdb.weekPlanning.groceryInput(S);
            const stamp = (await sdb.weekPlanning.stamps([S])).get(S);
            expect(() => JSON.stringify(g)).toThrow('grocery_input_not_serialisable');
            const rev = weeks[h];
            if (rev === null) {
              expect(g.week).toBeNull();
              expect(g.stamp).toBe(sourceStamp(null, []));
            } else {
              const present = MEMBERS[h].filter((m) => rows[m]?.on === h);
              expect(g.week?.personalMeals.map((m) => m.recipeId)).toEqual(
                present.map((m) => `r-${m}`),
              );
              expect(g.stamp).toBe(
                sourceStamp(
                  rev,
                  present.map((m) => rows[m]?.rev ?? -1),
                ),
              );
              expect(() => JSON.stringify(g.week)).toThrow('grocery_input_not_serialisable');
            }
            expect(stamp).toBe(g.stamp);
          }
          expect(await snapshot()).toEqual(before);
        },
      ),
      RUNS,
    );
  });
});
