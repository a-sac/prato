/**
 * "Who am I" read for `GET /api/me` (spec 011a AC8, 012 AC9). One query on `person.user_id` joined
 * to the household. Projects only what the SPA needs; never `user_id` or timestamps.
 */
import { eq } from 'drizzle-orm';
import { household, person } from './schema.ts';
import type { Db } from './types.ts';

export interface Me {
  person: { id: string; displayName: string } | null;
  household: { id: string; name: string | null; role: 'owner' | 'partner' } | null;
}

export async function readMe(db: Db, userId: string): Promise<Me> {
  const [row] = await db
    .select({
      id: person.id,
      displayName: person.displayName,
      role: person.role,
      householdId: household.id,
      householdName: household.name,
    })
    .from(person)
    .innerJoin(household, eq(household.id, person.householdId))
    .where(eq(person.userId, userId))
    .limit(1);
  if (!row) return { person: null, household: null };
  return {
    person: { id: row.id, displayName: row.displayName },
    household: { id: row.householdId, name: row.householdName, role: row.role },
  };
}
