/** Spec 028b AC5: the person-scoped `food_prefs` table, by SQLSTATE (synthetic rows only). */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { foodPrefs, person } from './schema.ts';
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

const DOC = {
  v: 1,
  sensitivities: [{ id: 'peanuts', level: 'allergy' }],
  excludedFoodIds: [],
  smallOkWeeklyCap: null,
  avoidTags: [],
  personalSlots: null,
  taste: {},
  onboarding: { status: 'new', done: [] },
};

let t: TestDb;
let ids: SeededHouseholds;

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

describe('food_prefs (028b)', () => {
  it('stores a doc with rev 0 by default', async () => {
    const [row] = await t.db
      .insert(foodPrefs)
      .values({ personId: ids.personA, doc: DOC })
      .returning();
    expect(row?.rev).toBe(0);
    expect(row?.doc).toEqual(DOC);
  });

  it('allows one row per person (23505)', async () => {
    await t.db.insert(foodPrefs).values({ personId: ids.personA, doc: DOC });
    expect(await sqlstate(t.db.insert(foodPrefs).values({ personId: ids.personA, doc: DOC }))).toBe(
      '23505',
    );
    await expect(
      t.db.insert(foodPrefs).values({ personId: ids.personB, doc: DOC }),
    ).resolves.toBeDefined();
  });

  it.each([[[]], ['x'], [3], [null]])('rejects the non-object doc %j', async (doc) => {
    expect(await sqlstate(t.db.insert(foodPrefs).values({ personId: ids.personA, doc }))).toBe(
      doc === null ? '23502' : '23514',
    );
  });

  it('rejects a negative rev (23514)', async () => {
    expect(
      await sqlstate(t.db.insert(foodPrefs).values({ personId: ids.personA, doc: DOC, rev: -1 })),
    ).toBe('23514');
  });

  it('rejects an unknown person (23503) and is deleted with the person', async () => {
    expect(
      await sqlstate(
        t.db
          .insert(foodPrefs)
          .values({ personId: '00000000-0000-4000-8000-00000000ffff', doc: DOC }),
      ),
    ).toBe('23503');
    await t.db.insert(foodPrefs).values({ personId: ids.personA, doc: DOC });
    await t.db.delete(person).where(eq(person.id, ids.personA));
    expect(await t.db.select().from(foodPrefs)).toEqual([]);
  });
});
