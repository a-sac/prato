import { auth_user, household, nutritionProfile, person } from '../schema.ts';
import type { Db } from '../types.ts';

export interface SeededHouseholds {
  h1: string;
  h2: string;
  personA: string;
  personB: string;
  personC: string;
  profileA: string;
  profileB: string;
}

function one<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error('insert returned no row');
  return row;
}

export interface SeedOptions {
  /** Auth user ids to link to persons A, B and C (`person.user_id`); unlinked when absent. */
  users?: { a?: string; b?: string; c?: string };
  /** Fixed household and person ids (twin runs on two databases, 029b P2); random when absent. */
  fixedIds?: { h1: string; h2: string; a: string; b: string; c: string };
}

/**
 * Synthetic data only. H1: owner "Pessoa A" and partner "Pessoa B", each with a profile.
 * H2: owner "Pessoa C", no profile.
 */
export async function seedHouseholds(
  db: Db,
  { users = {}, fixedIds }: SeedOptions = {},
): Promise<SeededHouseholds> {
  const fixed = (k: keyof NonNullable<SeedOptions['fixedIds']>) =>
    fixedIds ? { id: fixedIds[k] } : {};
  const h1 = one(
    await db
      .insert(household)
      .values({ ...fixed('h1'), name: 'Casa 1' })
      .returning(),
  ).id;
  const h2 = one(
    await db
      .insert(household)
      .values({ ...fixed('h2'), name: 'Casa 2' })
      .returning(),
  ).id;
  const [a, b, c] = await db
    .insert(person)
    .values([
      {
        ...fixed('a'),
        householdId: h1,
        role: 'owner',
        displayName: 'Pessoa A',
        userId: users.a ?? null,
      },
      {
        ...fixed('b'),
        householdId: h1,
        role: 'partner',
        displayName: 'Pessoa B',
        userId: users.b ?? null,
      },
      {
        ...fixed('c'),
        householdId: h2,
        role: 'owner',
        displayName: 'Pessoa C',
        userId: users.c ?? null,
      },
    ])
    .returning();
  if (!a || !b || !c) throw new Error('insert returned no row');
  const [pa, pb] = await db
    .insert(nutritionProfile)
    .values([{ personId: a.id }, { personId: b.id }])
    .returning();
  if (!pa || !pb) throw new Error('insert returned no row');
  return {
    h1,
    h2,
    personA: a.id,
    personB: b.id,
    personC: c.id,
    profileA: pa.id,
    profileB: pb.id,
  };
}

/** Synthetic user D: allowlisted in invite tests, an auth user with no person. */
export const USER_D_EMAIL = 'd@example.com';

/**
 * Inserts a bare auth user (no credentials, no person) for DB-level tests; API tests sign up
 * through Better Auth instead.
 */
export async function seedAuthUser(
  db: Db,
  email = USER_D_EMAIL,
  name = 'Pessoa D',
): Promise<string> {
  return one(await db.insert(auth_user).values({ email, name }).returning()).id;
}
