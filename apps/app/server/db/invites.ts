/**
 * Household invites (spec 012a, ADR-020). Trusted zone: the only module that touches
 * `household_invite`. Routes reach it through `sdb.invites` (owner-gated by `can`) and
 * `c.var.onboarding.acceptInvite`, never through `sdb.shared`.
 *
 * Lock order (no deadlocks): every operation first takes `household … FOR UPDATE`, and only then
 * touches invite or person rows. Tokens and hashes stay in local variables; nothing here logs, and
 * no thrown error carries them.
 */
import {
  can,
  HOUSEHOLD_MAX_MEMBERS,
  inviteExpiresAt,
  inviteStatus,
  type InviteStatus,
} from '@prato/domain';
import { and, count, eq, gt, isNull } from 'drizzle-orm';
import { hashInviteToken, isInviteTokenShape, newInviteToken } from './invite-token.ts';
import { household, householdInvite, person } from './schema.ts';
import type { Scope } from './scoped.ts';
import type { Db } from './types.ts';

export type Clock = () => Date;

/** Any handle that can run queries: the root `Db` or a transaction. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Conn = Db | Tx;

export type CreateInviteResult =
  | { ok: true; token: string; expiresAt: Date }
  | { ok: false; code: 'FORBIDDEN_ROLE' | 'HOUSEHOLD_FULL' };

export type RevokeInviteResult = { ok: true } | { ok: false; code: 'FORBIDDEN_ROLE' };

/** What the owner sees of the household's single not-accepted, not-revoked invite. */
export interface InviteView {
  email: string;
  expiresAt: string;
  status: Extract<InviteStatus, 'open' | 'expired'>;
}

export interface InviteOps {
  /** `email` must already be validated and normalized (`parseInviteEmail`). */
  create(email: string): Promise<CreateInviteResult>;
  revoke(): Promise<RevokeInviteResult>;
  /** The owner's current invite, or null; always null (and no SQL) for a partner. */
  current(): Promise<InviteView | null>;
}

const FORBIDDEN = { ok: false, code: 'FORBIDDEN_ROLE' } as const;

class HouseholdFull extends Error {
  override readonly name = 'HouseholdFull';
}

async function lockHousehold(tx: Conn, householdId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: household.id })
    .from(household)
    .where(eq(household.id, householdId))
    .for('update');
  return rows.length === 1;
}

async function memberCount(tx: Conn, householdId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(person)
    .where(eq(person.householdId, householdId));
  return row?.n ?? 0;
}

const notFinal = () => and(isNull(householdInvite.acceptedAt), isNull(householdInvite.revokedAt));

/** Invite operations bound to one scope; exposed to routes as `sdb.invites`. */
export function inviteOps(db: Db, scope: Scope, clock: Clock): InviteOps {
  const allowed = () => can(scope.role, 'invite');
  const h = scope.householdId;

  return Object.freeze({
    async create(email: string): Promise<CreateInviteResult> {
      if (!allowed()) return FORBIDDEN;
      const now = clock();
      const expiresAt = new Date(inviteExpiresAt(now.getTime()));
      const token = newInviteToken();
      try {
        await db.transaction(async (tx) => {
          await lockHousehold(tx, h);
          if ((await memberCount(tx, h)) >= HOUSEHOLD_MAX_MEMBERS) throw new HouseholdFull();
          await tx
            .update(householdInvite)
            .set({ revokedAt: now })
            .where(and(eq(householdInvite.householdId, h), notFinal()));
          await tx.insert(householdInvite).values({
            householdId: h,
            createdByPersonId: scope.personId,
            email,
            tokenHash: hashInviteToken(token),
            expiresAt,
          });
        });
      } catch (e) {
        if (e instanceof HouseholdFull) return { ok: false, code: 'HOUSEHOLD_FULL' };
        throw e;
      }
      return { ok: true, token, expiresAt };
    },

    async revoke(): Promise<RevokeInviteResult> {
      if (!allowed()) return FORBIDDEN;
      const now = clock();
      await db.transaction(async (tx) => {
        await lockHousehold(tx, h);
        await tx
          .update(householdInvite)
          .set({ revokedAt: now })
          .where(and(eq(householdInvite.householdId, h), notFinal()));
      });
      return { ok: true };
    },

    async current(): Promise<InviteView | null> {
      if (!allowed()) return null;
      const [row] = await db
        .select({
          email: householdInvite.email,
          expiresAt: householdInvite.expiresAt,
          acceptedAt: householdInvite.acceptedAt,
          revokedAt: householdInvite.revokedAt,
        })
        .from(householdInvite)
        .where(and(eq(householdInvite.householdId, h), notFinal()))
        .limit(1);
      if (!row) return null;
      const status = inviteStatus(
        { expiresAt: row.expiresAt.getTime(), acceptedAt: null, revokedAt: null },
        clock().getTime(),
      );
      if (status !== 'open' && status !== 'expired') return null;
      return { email: row.email, expiresAt: row.expiresAt.toISOString(), status };
    },
  });
}

/** True when an invite for `email` is open at `now` (AC9: blocks creating a household). */
export async function hasOpenInviteFor(tx: Conn, email: string, now: Date): Promise<boolean> {
  const rows = await tx
    .select({ id: householdInvite.id })
    .from(householdInvite)
    .where(and(eq(householdInvite.email, email), notFinal(), gt(householdInvite.expiresAt, now)))
    .limit(1);
  return rows.length > 0;
}

export type AcceptUser = Readonly<{ id: string; email: string; name: string }>;

export type AcceptInviteResult =
  | {
      ok: true;
      household: { id: string; name: string | null };
      me: { personId: string; role: 'partner' };
    }
  | { ok: false };

const INVALID: AcceptInviteResult = Object.freeze({ ok: false });

class Rollback extends Error {
  override readonly name = 'Rollback';
}

function tokenOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const token: unknown = (body as { token?: unknown }).token;
  return isInviteTokenShape(token) ? token : null;
}

/**
 * Accepts an invite for a user with no person yet (AC6–AC7). The caller has already answered
 * `ALREADY_IN_HOUSEHOLD`. Every failure, including any DB error, is the same `{ ok: false }` and
 * rolls back everything.
 */
export async function acceptInvite(
  db: Db,
  user: AcceptUser,
  body: unknown,
  clock: Clock,
): Promise<AcceptInviteResult> {
  const token = tokenOf(body);
  if (token === null) return INVALID;
  const tokenHash = hashInviteToken(token);
  const email = user.email.trim().toLowerCase();
  try {
    // Unlocked read: only to learn which household to lock. Everything is re-checked below.
    const [found] = await db
      .select({ householdId: householdInvite.householdId })
      .from(householdInvite)
      .where(eq(householdInvite.tokenHash, tokenHash))
      .limit(1);
    if (!found) return INVALID;
    return await db.transaction(async (tx) => {
      const now = clock();
      if (!(await lockHousehold(tx, found.householdId))) throw new Rollback();
      const [invite] = await tx
        .update(householdInvite)
        .set({ acceptedAt: now })
        .where(
          and(
            eq(householdInvite.tokenHash, tokenHash),
            eq(householdInvite.householdId, found.householdId),
            notFinal(),
            gt(householdInvite.expiresAt, now),
            eq(householdInvite.email, email),
          ),
        )
        .returning({ id: householdInvite.id });
      if (!invite) throw new Rollback();
      if ((await memberCount(tx, found.householdId)) >= HOUSEHOLD_MAX_MEMBERS) {
        throw new Rollback();
      }
      const [p] = await tx
        .insert(person)
        .values({
          householdId: found.householdId,
          role: 'partner',
          displayName: user.name,
          userId: user.id,
        })
        .returning({ id: person.id });
      if (!p) throw new Rollback();
      await tx
        .update(householdInvite)
        .set({ acceptedByPersonId: p.id })
        .where(eq(householdInvite.id, invite.id));
      const [hh] = await tx
        .select({ id: household.id, name: household.name })
        .from(household)
        .where(eq(household.id, found.householdId));
      if (!hh) throw new Rollback();
      return { ok: true, household: hh, me: { personId: p.id, role: 'partner' } } as const;
    });
  } catch {
    // Constraint, deadlock and serialization errors (23505, 23503, 40P01, 40001) included: the
    // transaction has rolled back and the answer is the uniform failure.
    return INVALID;
  }
}
