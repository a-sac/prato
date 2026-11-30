import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { household, nutritionProfile, person } from './schema.ts';
import { seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** SQLSTATE and constraint name of a rejected query (drizzle wraps the driver error in `cause`). */
async function rejection(p: PromiseLike<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await p;
  } catch (e) {
    const err = (e as { cause?: unknown }).cause ?? e;
    const { code, constraint } = err as { code?: string; constraint?: string };
    return { ...(code ? { code } : {}), ...(constraint ? { constraint } : {}) };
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

describe('core schema defaults', () => {
  it('generates uuid ids and timestamptz created_at/updated_at', async () => {
    const [h] = await t.db.insert(household).values({}).returning();
    expect(h?.id).toMatch(UUID);
    expect(h?.name).toBeNull();
    expect(h?.createdAt).toBeInstanceOf(Date);
    expect(h?.updatedAt).toBeInstanceOf(Date);
    const cols = await t.query<{ column_name: string; data_type: string }>(
      `select column_name, data_type from information_schema.columns
       where table_schema = 'public' and column_name in ('id', 'created_at', 'updated_at')
         and table_name <> 'deploy_target'`,
    );
    // 9 core + 13 Better Auth (auth_rate_limit has an id only).
    expect(cols).toHaveLength(22);
    for (const c of cols) {
      expect(c.data_type).toBe(c.column_name === 'id' ? 'uuid' : 'timestamp with time zone');
    }
  });

  it('updated_at changes on update and created_at does not', async () => {
    const [before] = await t.db.select().from(person).where(eq(person.id, ids.personA));
    await t.db.update(person).set({ displayName: 'Pessoa A2' }).where(eq(person.id, ids.personA));
    const [after] = await t.db.select().from(person).where(eq(person.id, ids.personA));
    expect(after?.updatedAt.getTime()).toBeGreaterThan(before?.updatedAt.getTime() ?? Infinity);
    expect(after?.createdAt.getTime()).toBe(before?.createdAt.getTime());
  });
});

describe('core schema constraints (AC4)', () => {
  it('rejects an unknown role', async () => {
    const [h] = await t.db.insert(household).values({}).returning();
    expect(
      await rejection(
        t.db.insert(person).values({
          householdId: h?.id ?? '',
          role: 'admin' as 'owner',
          displayName: 'Pessoa X',
        }),
      ),
    ).toEqual({ code: '23514', constraint: 'person_role_check' });
  });

  it('rejects a second owner in one household', async () => {
    expect(
      await rejection(
        t.db.insert(person).values({ householdId: ids.h1, role: 'owner', displayName: 'Outra' }),
      ),
    ).toEqual({ code: '23505', constraint: 'person_household_role_key' });
  });

  it('rejects a third person in one household', async () => {
    for (const role of ['owner', 'partner'] as const) {
      expect(
        await rejection(
          t.db.insert(person).values({ householdId: ids.h1, role, displayName: 'Terceira' }),
        ),
      ).toEqual({ code: '23505', constraint: 'person_household_role_key' });
    }
    const rows = await t.db.select().from(person).where(eq(person.householdId, ids.h1));
    expect(rows).toHaveLength(2);
  });

  it.each(['', '   ', 'x'.repeat(61)])('rejects display_name %j', async (displayName) => {
    expect(
      await rejection(
        t.db.insert(person).values({ householdId: ids.h2, role: 'partner', displayName }),
      ),
    ).toEqual({ code: '23514', constraint: 'person_display_name_check' });
  });

  it('accepts a 60-character display_name', async () => {
    await expect(
      t.db
        .insert(person)
        .values({ householdId: ids.h2, role: 'partner', displayName: 'x'.repeat(60) }),
    ).resolves.toBeDefined();
  });

  it('rejects an 81-character household name and accepts 80', async () => {
    expect(await rejection(t.db.insert(household).values({ name: 'x'.repeat(81) }))).toEqual({
      code: '23514',
      constraint: 'household_name_check',
    });
    await expect(t.db.insert(household).values({ name: 'x'.repeat(80) })).resolves.toBeDefined();
  });

  it('rejects a second profile for the same person', async () => {
    expect(
      await rejection(t.db.insert(nutritionProfile).values({ personId: ids.personA })),
    ).toEqual({ code: '23505', constraint: 'nutrition_profile_person_id_key' });
  });

  it('rejects a profile for a non-existent person', async () => {
    expect(
      await rejection(
        t.db.insert(nutritionProfile).values({ personId: '00000000-0000-4000-8000-000000000000' }),
      ),
    ).toEqual({ code: '23503', constraint: 'nutrition_profile_person_id_fkey' });
  });

  it('rejects deleting a household that still has people', async () => {
    // ON DELETE RESTRICT raises restrict_violation (23001), not foreign_key_violation (23503).
    expect(await rejection(t.db.delete(household).where(eq(household.id, ids.h1)))).toEqual({
      code: '23001',
      constraint: 'person_household_id_fkey',
    });
  });
});

describe('privacy cascade', () => {
  it("deleting person A deletes A's profile and leaves B's untouched", async () => {
    await t.db.delete(person).where(eq(person.id, ids.personA));
    const profiles = await t.db.select().from(nutritionProfile);
    expect(profiles.map((p) => p.personId).sort()).toEqual([ids.personB].sort());
    const people = await t.db.select().from(person).where(eq(person.householdId, ids.h1));
    expect(people.map((p) => p.id)).toEqual([ids.personB]);
  });
});
