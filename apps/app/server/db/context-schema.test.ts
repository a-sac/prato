/** Spec 029b AC1: the household and person context tables, by SQLSTATE (synthetic rows only). */
import { defaultHouseholdContext, defaultPersonContext } from '@prato/domain';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { householdContext, nutritionProfile, person, personContext } from './schema.ts';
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

describe('household_context (029b AC1)', () => {
  it('stores a doc with rev 0 by default', async () => {
    const doc = defaultHouseholdContext([ids.personA, ids.personB]);
    const [row] = await t.db
      .insert(householdContext)
      .values({ householdId: ids.h1, doc })
      .returning();
    expect(row?.rev).toBe(0);
    expect(row?.doc).toEqual(doc);
  });

  it('allows one row per household (23505)', async () => {
    await t.db.insert(householdContext).values({ householdId: ids.h1, doc: {} });
    expect(
      await sqlstate(t.db.insert(householdContext).values({ householdId: ids.h1, doc: {} })),
    ).toBe('23505');
    await expect(
      t.db.insert(householdContext).values({ householdId: ids.h2, doc: {} }),
    ).resolves.toBeDefined();
  });

  it.each([[[]], ['x'], [3], [null]])('rejects the non-object doc %j (23514)', async (doc) => {
    expect(await sqlstate(t.db.insert(householdContext).values({ householdId: ids.h1, doc }))).toBe(
      doc === null ? '23502' : '23514',
    );
  });

  it('rejects a negative rev (23514)', async () => {
    expect(
      await sqlstate(
        t.db.insert(householdContext).values({ householdId: ids.h1, doc: {}, rev: -1 }),
      ),
    ).toBe('23514');
  });
});

describe('person_context (029b AC1)', () => {
  it('allows one row per person (23505)', async () => {
    const doc = defaultPersonContext();
    await t.db.insert(personContext).values({ personId: ids.personA, doc });
    expect(await sqlstate(t.db.insert(personContext).values({ personId: ids.personA, doc }))).toBe(
      '23505',
    );
  });

  it('rejects a negative rev or a non-object doc (23514)', async () => {
    expect(
      await sqlstate(
        t.db.insert(personContext).values({ personId: ids.personA, doc: {}, rev: -1 }),
      ),
    ).toBe('23514');
    expect(
      await sqlstate(t.db.insert(personContext).values({ personId: ids.personA, doc: [1] })),
    ).toBe('23514');
  });

  it("deleting A's person removes only A's person_context", async () => {
    const doc = defaultPersonContext();
    await t.db.insert(personContext).values([
      { personId: ids.personA, doc },
      { personId: ids.personB, doc },
      { personId: ids.personC, doc },
    ]);
    await t.db.insert(householdContext).values({ householdId: ids.h1, doc: {} });
    await t.db.delete(nutritionProfile).where(eq(nutritionProfile.personId, ids.personA));
    await t.db.delete(person).where(eq(person.id, ids.personA));
    const left = await t.db.select({ personId: personContext.personId }).from(personContext);
    expect(left.map((r) => r.personId).sort()).toEqual([ids.personB, ids.personC].sort());
    expect(await t.db.select().from(householdContext)).toHaveLength(1);
  });
});
