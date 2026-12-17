/** Spec 025f: `supplement` and `supplement_log` constraints, by SQLSTATE (synthetic rows only). */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { person, supplement, supplementLog } from './schema.ts';
import { seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';

async function sqlstate(p: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    const err = (e as { cause?: unknown }).cause ?? e;
    return (err as { code?: string }).code;
  }
  throw new Error('expected the query to be rejected');
}

let t: TestDb;
let ids: SeededHouseholds;

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const spec = { name: 'Suplemento A', timing: { at: 'anytime' }, frequency: { kind: 'daily' } };
type Item = typeof supplement.$inferInsert;
type Log = typeof supplementLog.$inferInsert;
const item = (over: Partial<Item> = {}): Item => ({
  personId: ids.personA,
  spec,
  nameKey: 'suplemento a',
  source: 'self',
  ...over,
});
const insertItem = async (over: Partial<Item> = {}) => {
  const [r] = await t.db.insert(supplement).values(item(over)).returning();
  if (!r) throw new Error('no row');
  return r;
};
const log = (over: Partial<Log> & Pick<Log, 'supplementId'>): Log => ({
  personId: ids.personA,
  takenOn: '2026-03-02',
  status: 'taken',
  source: 'app',
  ...over,
});

describe('supplement (025f)', () => {
  it('stores an item with a null stopped_on and timestamps', async () => {
    const r = await insertItem();
    expect(r).toMatchObject({ source: 'self', stoppedOn: null, nameKey: 'suplemento a' });
    expect(r.spec).toEqual(spec);
    expect(r.createdAt).toBeInstanceOf(Date);
  });

  it('checks source, spec type and not-null columns', async () => {
    const ins = (over: Partial<Item>) => t.db.insert(supplement).values(item(over));
    expect(await sqlstate(ins({ source: 'doctor' as 'self' }))).toBe('23514');
    expect(await sqlstate(ins({ spec: [1] }))).toBe('23514');
    expect(await sqlstate(ins({ spec: 'x' }))).toBe('23514');
    expect(await sqlstate(ins({ spec: null }))).toBe('23502');
    expect(await sqlstate(ins({ nameKey: null as unknown as string }))).toBe('23502');
    expect(await sqlstate(ins({ personId: ids.h1 }))).toBe('23503');
  });

  it('allows one active item per name key per person; stopped and other persons are free', async () => {
    await insertItem();
    expect(await sqlstate(t.db.insert(supplement).values(item({})))).toBe('23505');
    await insertItem({ stoppedOn: '2026-01-01' });
    await insertItem({ stoppedOn: '2026-02-01' });
    await insertItem({ personId: ids.personB });
  });
});

describe('supplement_log (025f)', () => {
  it('stores one log per item per day', async () => {
    const s = await insertItem();
    await t.db.insert(supplementLog).values(log({ supplementId: s.id }));
    expect(await sqlstate(t.db.insert(supplementLog).values(log({ supplementId: s.id })))).toBe(
      '23505',
    );
    await t.db.insert(supplementLog).values(log({ supplementId: s.id, takenOn: '2026-03-03' }));
  });

  it('checks status and source', async () => {
    const s = await insertItem();
    const ins = (over: Partial<Log>) =>
      t.db.insert(supplementLog).values(log({ supplementId: s.id, ...over }));
    expect(await sqlstate(ins({ status: 'missed' as 'taken' }))).toBe('23514');
    expect(await sqlstate(ins({ source: 'mcp' as 'app' }))).toBe('23514');
    expect(await sqlstate(ins({ status: null as unknown as 'taken' }))).toBe('23502');
  });

  it("cannot point at another person's item (composite FK)", async () => {
    const s = await insertItem();
    expect(
      await sqlstate(
        t.db.insert(supplementLog).values(log({ supplementId: s.id, personId: ids.personB })),
      ),
    ).toBe('23503');
    expect(
      await sqlstate(
        t.db.insert(supplementLog).values(log({ supplementId: s.id, personId: ids.personC })),
      ),
    ).toBe('23503');
  });

  it('deleting an item removes its logs only', async () => {
    const s1 = await insertItem();
    const s2 = await insertItem({ nameKey: 'suplemento b' });
    await t.db
      .insert(supplementLog)
      .values([log({ supplementId: s1.id }), log({ supplementId: s2.id })]);
    await t.db.delete(supplement).where(eq(supplement.id, s1.id));
    const left = await t.db.select({ id: supplementLog.supplementId }).from(supplementLog);
    expect(left).toEqual([{ id: s2.id }]);
  });

  it("deleting A's person removes only A's items and logs", async () => {
    const a = await insertItem();
    const b = await insertItem({ personId: ids.personB });
    await t.db
      .insert(supplementLog)
      .values([log({ supplementId: a.id }), log({ supplementId: b.id, personId: ids.personB })]);
    await t.db.delete(person).where(eq(person.id, ids.personA));
    expect(await t.db.select({ p: supplement.personId }).from(supplement)).toEqual([
      { p: ids.personB },
    ]);
    expect(await t.db.select({ p: supplementLog.personId }).from(supplementLog)).toEqual([
      { p: ids.personB },
    ]);
  });
});
