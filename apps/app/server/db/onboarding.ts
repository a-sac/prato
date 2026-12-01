/**
 * Pre-scope operations (spec 012): what a signed-in user can do before they have a `Scope`. Lives
 * in the trusted zone; routes reach it only through the bound `c.var.onboarding`. 012a adds
 * `acceptInvite`.
 */
import { eq } from 'drizzle-orm';
import { hasUnsafeNameChars } from '../http/text.ts';
import { household, person } from './schema.ts';
import type { Db } from './types.ts';

/** Same bound as the `household_name_check` constraint (`char_length(name) <= 80`). */
export const MAX_HOUSEHOLD_NAME_LENGTH = 80;

export type CreateHouseholdCode = 'INVALID_HOUSEHOLD_NAME' | 'ALREADY_IN_HOUSEHOLD';
export type CreateHouseholdResult =
  | {
      ok: true;
      household: { id: string; name: string | null };
      me: { personId: string; role: 'owner' };
    }
  | { ok: false; code: CreateHouseholdCode };

/**
 * Trimmed name, blank → null; `undefined` when invalid (too long, or control/bidi characters).
 * Counts code points like `char_length`.
 */
export function parseHouseholdName(input: unknown): string | null | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const raw: unknown = (input as { name?: unknown }).name;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const name = raw.trim();
  if (name === '') return null;
  if (hasUnsafeNameChars(name)) return undefined;
  return Array.from(name).length > MAX_HOUSEHOLD_NAME_LENGTH ? undefined : name;
}

export type OnboardingUser = Readonly<{ id: string; name: string }>;

/** Pre-scope operations bound to one session user. */
export interface Onboarding {
  createHousehold: (input: unknown) => Promise<CreateHouseholdResult>;
}

/** The session user's pre-scope operations. */
export type OnboardingBinder = (user: OnboardingUser) => Onboarding;

const ALREADY: CreateHouseholdResult = { ok: false, code: 'ALREADY_IN_HOUSEHOLD' };

class AlreadyInHousehold extends Error {
  override readonly name = 'AlreadyInHousehold';
}

function isUserLinkConflict(e: unknown): boolean {
  const cause: unknown = e instanceof Error ? (e.cause ?? e) : undefined;
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    cause.code === '23505' &&
    'constraint' in cause &&
    cause.constraint === 'person_user_id_key'
  );
}

/**
 * Creates a household and its `owner` person for a user who has none, in one transaction. Only
 * `input.name` is read; ids come from the session user. A lost race on `person_user_id_key`
 * rolls back and answers `ALREADY_IN_HOUSEHOLD`.
 */
export async function createHousehold(
  db: Db,
  user: OnboardingUser,
  input: unknown,
): Promise<CreateHouseholdResult> {
  const name = parseHouseholdName(input);
  if (name === undefined) return { ok: false, code: 'INVALID_HOUSEHOLD_NAME' };
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: person.id })
        .from(person)
        .where(eq(person.userId, user.id))
        .limit(1);
      if (existing) throw new AlreadyInHousehold();
      const [h] = await tx
        .insert(household)
        .values({ name })
        .returning({ id: household.id, name: household.name });
      if (!h) throw new Error('insert returned no row');
      const [p] = await tx
        .insert(person)
        .values({ householdId: h.id, role: 'owner', displayName: user.name, userId: user.id })
        .returning({ id: person.id });
      if (!p) throw new Error('insert returned no row');
      return { ok: true, household: h, me: { personId: p.id, role: 'owner' } } as const;
    });
  } catch (e) {
    if (e instanceof AlreadyInHousehold || isUserLinkConflict(e)) return ALREADY;
    throw e;
  }
}

/**
 * Binds the trusted `Db` so middleware outside `server/db` can hand routes `c.var.onboarding`
 * without ever holding the raw handle (ADR-051).
 */
export function onboardingFor(db: Db): OnboardingBinder {
  return (user) => {
    const bound = { id: user.id, name: user.name };
    return { createHousehold: (input) => createHousehold(db, bound, input) };
  };
}
