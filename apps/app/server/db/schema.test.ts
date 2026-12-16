import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auth_user, household, householdInvite, nutritionProfile, person } from './schema.ts';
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
    // 54 core (12 + recipe, household_context, person_context, plan_rules_version, supplement,
    // supplement_log, week_plan, week_plan_person, household_product, body_measurement,
    // estimate_profile, shopping_list, shopping_item, plan_fit, store, store_product, price_point,
    // food_prefs) + 13 Better Auth (auth_rate_limit
    // has an id only) + 18 OAuth/JWKS (013: jwks 2, client 3, resource 3, client_resource 2,
    // refresh 2, access 2, consent 3, assertion 1).
    expect(cols).toHaveLength(96);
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

describe('person ↔ auth user link (011a AC6)', () => {
  async function insertUser(email: string): Promise<string> {
    const [u] = await t.db
      .insert(auth_user)
      .values({ name: 'Utilizador', email, emailVerified: false, updatedAt: new Date() })
      .returning();
    if (!u) throw new Error('insert returned no row');
    return u.id;
  }

  it('existing rows keep user_id NULL and two unlinked persons coexist', async () => {
    const rows = await t.db.select().from(person);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.userId === null)).toBe(true);
  });

  it('links a person to a user, and rejects a second person for the same user (23505)', async () => {
    const u = await insertUser('a@example.com');
    await t.db.update(person).set({ userId: u }).where(eq(person.id, ids.personA));
    expect(
      await rejection(t.db.update(person).set({ userId: u }).where(eq(person.id, ids.personC))),
    ).toEqual({ code: '23505', constraint: 'person_user_id_key' });
  });

  it('rejects an unknown user_id (23503)', async () => {
    expect(
      await rejection(
        t.db
          .update(person)
          .set({ userId: '00000000-0000-4000-8000-000000000000' })
          .where(eq(person.id, ids.personA)),
      ),
    ).toEqual({ code: '23503', constraint: 'person_user_id_fkey' });
  });

  it('rejects deleting a linked auth user (23001, ON DELETE RESTRICT)', async () => {
    const u = await insertUser('a@example.com');
    await t.db.update(person).set({ userId: u }).where(eq(person.id, ids.personA));
    expect(await rejection(t.db.delete(auth_user).where(eq(auth_user.id, u)))).toEqual({
      code: '23001',
      constraint: 'person_user_id_fkey',
    });
  });

  it('seedHouseholds links persons to the given users', async () => {
    const t2 = await createTestDb();
    try {
      const users = {
        a: await (async () => {
          const [u] = await t2.db
            .insert(auth_user)
            .values({
              name: 'A',
              email: 'a@example.com',
              emailVerified: false,
              updatedAt: new Date(),
            })
            .returning();
          return u?.id ?? '';
        })(),
      };
      const s = await seedHouseholds(t2.db, { users });
      const rows = await t2.db.select().from(person);
      expect(rows.find((r) => r.id === s.personA)?.userId).toBe(users.a);
      expect(rows.filter((r) => r.userId === null)).toHaveLength(2);
    } finally {
      await t2.close();
    }
  });
});

describe('household_invite constraints (012a)', () => {
  const HASH = 'a'.repeat(64);
  const valid = () => ({
    householdId: ids.h1,
    createdByPersonId: ids.personA,
    email: 'd@example.com',
    tokenHash: HASH,
    expiresAt: new Date('2030-01-01T00:00:00Z'),
  });

  it('accepts a valid open invite', async () => {
    const [row] = await t.db.insert(householdInvite).values(valid()).returning();
    expect(row?.id).toMatch(UUID);
    expect(row?.acceptedAt).toBeNull();
  });

  it.each([
    ['an un-normalized email', { email: ' D@example.com' }, 'household_invite_email_check'],
    [
      'a 255-character email',
      { email: `${'x'.repeat(243)}@example.com` },
      'household_invite_email_check',
    ],
    ['an upper-case hash', { tokenHash: 'A'.repeat(64) }, 'household_invite_token_hash_check'],
    ['a short hash', { tokenHash: 'a'.repeat(63) }, 'household_invite_token_hash_check'],
    [
      'accepted and revoked',
      { acceptedAt: new Date(), revokedAt: new Date() },
      'household_invite_final_check',
    ],
    [
      'accepted_by without accepted_at',
      { acceptedByPersonId: 'B' },
      'household_invite_accepted_by_check',
    ],
  ])('rejects %s (23514)', async (_label, patch, constraint) => {
    const values = {
      ...valid(),
      ...patch,
      ...('acceptedByPersonId' in patch ? { acceptedByPersonId: ids.personB } : {}),
    };
    expect(await rejection(t.db.insert(householdInvite).values(values))).toEqual({
      code: '23514',
      constraint,
    });
  });

  it('allows one open invite per household (23505) but any number of final ones', async () => {
    await t.db.insert(householdInvite).values(valid());
    expect(
      await rejection(
        t.db.insert(householdInvite).values({ ...valid(), tokenHash: 'b'.repeat(64) }),
      ),
    ).toEqual({ code: '23505', constraint: 'household_invite_one_open_key' });
    await t.db
      .insert(householdInvite)
      .values({ ...valid(), tokenHash: 'c'.repeat(64), revokedAt: new Date() });
    await t.db.insert(householdInvite).values({
      ...valid(),
      householdId: ids.h2,
      createdByPersonId: ids.personC,
      tokenHash: 'd'.repeat(64),
    });
  });

  it('rejects a reused token hash (23505)', async () => {
    await t.db.insert(householdInvite).values({ ...valid(), revokedAt: new Date() });
    expect(await rejection(t.db.insert(householdInvite).values(valid()))).toEqual({
      code: '23505',
      constraint: 'household_invite_token_hash_key',
    });
  });

  it('cascades with its creator and nulls accepted_by when that person goes', async () => {
    const [row] = await t.db
      .insert(householdInvite)
      .values({ ...valid(), acceptedAt: new Date(), acceptedByPersonId: ids.personB })
      .returning();
    await t.db.delete(nutritionProfile).where(eq(nutritionProfile.personId, ids.personB));
    await t.db.delete(person).where(eq(person.id, ids.personB));
    const [after] = await t.db
      .select()
      .from(householdInvite)
      .where(eq(householdInvite.id, row?.id ?? ''));
    expect(after?.acceptedByPersonId).toBeNull();
    await t.db.delete(nutritionProfile).where(eq(nutritionProfile.personId, ids.personA));
    await t.db.delete(person).where(eq(person.id, ids.personA));
    expect(await t.db.select().from(householdInvite)).toEqual([]);
  });
});
