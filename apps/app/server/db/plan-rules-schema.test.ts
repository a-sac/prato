/** Spec 022 AC1: `plan_rules_version` constraints, by SQLSTATE (synthetic rows only). */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { person, planRulesVersion } from './schema.ts';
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

const content = { groups: [], slots: [], daily: { rest: {} }, rules: [] };
const at = new Date('2026-01-02T10:00:00Z');
type Row = typeof planRulesVersion.$inferInsert;
const row = (over: Partial<Row>): Row => ({
  personId: ids.personA,
  version: 1,
  status: 'draft',
  source: 'pdf',
  content,
  ...over,
});
const active = (over: Partial<Row> = {}): Row =>
  row({ status: 'active', activatedAt: at, effectiveFrom: '2026-01-05', ...over });
const insert = (r: Row) => t.db.insert(planRulesVersion).values(r);

describe('plan_rules_version (022 AC1)', () => {
  it('stores a draft with defaults and a null based_on', async () => {
    const [r] = await insert(row({})).returning();
    expect(r).toMatchObject({ version: 1, status: 'draft', basedOn: null, effectiveFrom: null });
    expect(r?.activatedAt).toBeNull();
    expect(r?.content).toEqual(content);
  });

  it('allows one draft and one active per person, and many superseded', async () => {
    await insert(row({ version: 1, status: 'superseded' }));
    await insert(row({ version: 2, status: 'superseded' }));
    await insert(active({ version: 3 }));
    await insert(row({ version: 4 }));
    expect(await sqlstate(insert(row({ version: 5 })))).toBe('23505');
    expect(await sqlstate(insert(active({ version: 6 })))).toBe('23505');
    // Another person is independent.
    await insert(row({ personId: ids.personB, version: 1 }));
    await insert(active({ personId: ids.personB, version: 2 }));
  });

  it('rejects a duplicate (person, version)', async () => {
    await insert(row({ version: 1, status: 'superseded' }));
    expect(await sqlstate(insert(row({ version: 1 })))).toBe('23505');
  });

  it('checks version, status, source and the lifecycle fields', async () => {
    expect(await sqlstate(insert(row({ version: 0 })))).toBe('23514');
    expect(await sqlstate(insert(row({ status: 'open' as 'draft' })))).toBe('23514');
    expect(await sqlstate(insert(row({ source: 'fax' as 'pdf' })))).toBe('23514');
    expect(await sqlstate(insert(active({ activatedAt: null })))).toBe('23514');
    expect(await sqlstate(insert(active({ effectiveFrom: null })))).toBe('23514');
    expect(await sqlstate(insert(row({ activatedAt: at })))).toBe('23514');
    expect(await sqlstate(insert(row({ content: null })))).toBe('23502');
    expect(await sqlstate(insert(row({ personId: ids.h1 })))).toBe('23503');
  });

  it("deleting A's person removes only A's versions", async () => {
    await insert(row({}));
    await insert(row({ personId: ids.personB }));
    await t.db.delete(person).where(eq(person.id, ids.personA));
    const left = await t.db.select({ personId: planRulesVersion.personId }).from(planRulesVersion);
    expect(left).toEqual([{ personId: ids.personB }]);
  });
});
