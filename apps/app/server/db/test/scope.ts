/**
 * Test-only scope minting (012 AC1). Production code gets a `Scope` only from `resolveScope`;
 * tests mint one for an existing (possibly unlinked) synthetic person. The db boundary lint bans
 * importing this module from route or MCP code.
 */
import { eq } from 'drizzle-orm';
import type { Scope } from '../scoped.ts';
import { person } from '../schema.ts';
import type { Db } from '../types.ts';

export async function scopeForPerson(db: Db, personId: string): Promise<Scope> {
  const [row] = await db
    .select({ personId: person.id, householdId: person.householdId, role: person.role })
    .from(person)
    .where(eq(person.id, personId));
  if (!row) throw new Error('no such person');
  return Object.freeze({ ...row }) as Scope;
}
