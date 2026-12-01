/**
 * Context store (spec 029b, Design): the compare-and-swap write loop against PGlite, with
 * `ScopedDb` doubles that interleave rival writes between our read and our write.
 */
import type { HouseholdOp, PersonOp } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scopedDb, type ScopedDb } from '../db/scoped.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import {
  CONTEXT_WRITE_RETRIES,
  readHouseholdContext,
  readPersonContext,
  StoredContextInvalid,
  writeHouseholdOps,
  writePersonOps,
} from './store.ts';

const today = '2026-12-02';
let t: TestDb;
let ids: SeededHouseholds;
let n = 0;
const deps = () => ({ today, newId: () => `gen-${String(++n)}` });

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));

const equip = (item: 'oven' | 'grill'): HouseholdOp => ({
  op: 'setEquipment',
  item,
  enabled: true,
});
const sick: PersonOp = {
  op: 'putPrivateMode',
  mode: { id: 's1', kind: 'sick', from: '2026-12-03', to: '2026-12-04' },
};

async function householdRow() {
  return t.query<{ doc: string; rev: number; updated_at: string }>(
    'select doc::text as doc, rev, updated_at::text as updated_at from household_context',
  );
}

type Shared = ScopedDb['shared'];

/** `sdb` with `shared` methods replaced; the rest delegates to the real capability. */
function withShared(sdb: ScopedDb, patch: Partial<Shared>): ScopedDb {
  return { ...sdb, shared: { ...sdb.shared, ...patch } };
}

describe('read', () => {
  it('gives defaults and rev 0 without writing', async () => {
    const sdb = await sdbOf(ids.personA);
    const r = await readHouseholdContext(sdb, today);
    expect(r.rev).toBe(0);
    expect(Object.keys(r.context.pattern).sort()).toEqual([ids.personA, ids.personB].sort());
    expect(await readPersonContext(sdb, today)).toEqual({ context: { v: 1, modes: [] }, rev: 0 });
    expect(await householdRow()).toEqual([]);
  });
});

describe('writeHouseholdOps', () => {
  it('inserts with rev 1, then updates with rev + 1', async () => {
    const sdb = await sdbOf(ids.personA);
    const one = await writeHouseholdOps(sdb, [equip('oven')], deps());
    expect(one).toMatchObject({ ok: true, rev: 1 });
    const two = await writeHouseholdOps(sdb, [equip('grill')], deps());
    expect(two).toMatchObject({ ok: true, rev: 2 });
    const read = await readHouseholdContext(await sdbOf(ids.personB), today);
    expect(read.rev).toBe(2);
    expect([...read.context.equipment].sort()).toEqual(['grill', 'oven']);
  });

  it('retries after one rival write between read and update and keeps both ops', async () => {
    const a = await sdbOf(ids.personA);
    const b = await sdbOf(ids.personB);
    await writeHouseholdOps(a, [equip('oven')], deps());
    let calls = 0;
    const racing = withShared(a, {
      update: async (name, set, where) => {
        if (calls++ === 0) await writeHouseholdOps(b, [equip('grill')], deps());
        return a.shared.update(name, set, where);
      },
    });
    const r = await writeHouseholdOps(
      racing,
      [{ op: 'setBusy', memberId: ids.personA, date: '2026-12-03', minutes: 20 }],
      deps(),
    );
    expect(calls).toBe(2);
    expect(r).toMatchObject({ ok: true, rev: 3 });
    const read = await readHouseholdContext(a, today);
    expect([...read.context.equipment].sort()).toEqual(['grill', 'oven']);
    expect(read.context.busy).toHaveLength(1);
  });

  it(`gives conflict after ${String(CONTEXT_WRITE_RETRIES + 1)} attempts and writes nothing`, async () => {
    const a = await sdbOf(ids.personA);
    await writeHouseholdOps(a, [equip('oven')], deps());
    const before = await householdRow();
    let calls = 0;
    const always = withShared(a, {
      update: () => {
        calls++;
        return Promise.resolve([]);
      },
    });
    expect(await writeHouseholdOps(always, [equip('grill')], deps())).toEqual({
      ok: false,
      code: 'conflict',
    });
    expect(calls).toBe(4);
    expect(await householdRow()).toEqual(before);
  });

  it('retries a rival first insert (23505) as an update', async () => {
    const a = await sdbOf(ids.personA);
    const b = await sdbOf(ids.personB);
    let inserts = 0;
    const racing = withShared(a, {
      insert: async (name, values) => {
        if (inserts++ === 0) await writeHouseholdOps(b, [equip('grill')], deps());
        return a.shared.insert(name, values);
      },
    });
    const r = await writeHouseholdOps(racing, [equip('oven')], deps());
    expect(inserts).toBe(1);
    expect(r).toMatchObject({ ok: true, rev: 2 });
    const read = await readHouseholdContext(a, today);
    expect([...read.context.equipment].sort()).toEqual(['grill', 'oven']);
  });

  it('rethrows insert errors other than 23505', async () => {
    const a = await sdbOf(ids.personA);
    const boom = withShared(a, { insert: () => Promise.reject(new Error('boom')) });
    await expect(writeHouseholdOps(boom, [equip('oven')], deps())).rejects.toThrow('boom');
  });

  it('returns domain issues and writes nothing for invalid ops', async () => {
    const a = await sdbOf(ids.personA);
    const r = await writeHouseholdOps(a, [{ op: 'nope' }], deps());
    expect(r).toEqual({
      ok: false,
      code: 'invalid',
      issues: [{ code: 'badShape', path: 'ops[0].op' }],
    });
    expect(await householdRow()).toEqual([]);
  });

  it('a stored invalid doc throws and stays byte-identical', async () => {
    await t.query(
      `insert into household_context (household_id, doc, rev)
       values ('${ids.h1}', '{"v": 9, "secret": "x"}', 4)`,
    );
    const before = await householdRow();
    const a = await sdbOf(ids.personA);
    const err = await writeHouseholdOps(a, [equip('oven')], deps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoredContextInvalid);
    expect((err as StoredContextInvalid).codes.length).toBeGreaterThan(0);
    expect((err as Error).message).toBe('context_doc_invalid');
    await expect(readHouseholdContext(a, today)).rejects.toBeInstanceOf(StoredContextInvalid);
    expect(await householdRow()).toEqual(before);
  });
});

describe('writePersonOps', () => {
  it('writes only the caller row and keeps the household row untouched', async () => {
    const a = await sdbOf(ids.personA);
    const b = await sdbOf(ids.personB);
    expect(await writePersonOps(a, [sick], deps())).toMatchObject({ ok: true, rev: 1 });
    expect((await readPersonContext(a, today)).context.modes).toHaveLength(1);
    expect(await readPersonContext(b, today)).toEqual({ context: { v: 1, modes: [] }, rev: 0 });
    expect(await householdRow()).toEqual([]);
  });

  it('runs the same CAS loop on person_context', async () => {
    const a = await sdbOf(ids.personA);
    let calls = 0;
    const racing: ScopedDb = {
      ...a,
      own: {
        ...a.own,
        update: async (name, set, where) => {
          if (calls++ === 0)
            await writePersonOps(a, [{ ...sick, mode: { ...sick.mode, id: 's2' } }], deps());
          return a.own.update(name, set, where);
        },
      },
    };
    await writePersonOps(a, [{ ...sick, mode: { ...sick.mode, id: 's0' } }], deps());
    const r = await writePersonOps(racing, [sick], deps());
    expect(r).toMatchObject({ ok: true, rev: 3 });
    expect((await readPersonContext(a, today)).context.modes.map((m) => m.id)).toEqual([
      's0',
      's1',
      's2',
    ]);
  });

  it('rejects household ops at ops[i].op', async () => {
    const a = await sdbOf(ids.personA);
    expect(await writePersonOps(a, [equip('oven')], deps())).toEqual({
      ok: false,
      code: 'invalid',
      issues: [{ code: 'badShape', path: 'ops[0].op' }],
    });
  });
});
