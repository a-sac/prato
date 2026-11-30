/**
 * "Who am I" read for `GET /api/me` (spec 011a, AC8). One query on `person.user_id`; 012 extends
 * this same function with the household (012 AC9). Projects only what the SPA needs.
 */
import { eq } from 'drizzle-orm';
import { person } from './schema.ts';
import type { Db } from './types.ts';

export interface Me {
  person: { id: string; displayName: string } | null;
}

export async function readMe(db: Db, userId: string): Promise<Me> {
  const [row] = await db
    .select({ id: person.id, displayName: person.displayName })
    .from(person)
    .where(eq(person.userId, userId))
    .limit(1);
  return { person: row ?? null };
}
