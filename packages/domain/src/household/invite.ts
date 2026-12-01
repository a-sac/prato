/**
 * Household invite rules (spec 012a, ADR-018/020). Pure: instants are epoch-ms numbers and the
 * clock is passed in.
 */

/** ADR-018: two-person households. Raising it is a deliberate later change. */
export const HOUSEHOLD_MAX_MEMBERS = 2;
/** An invite is valid for 72 hours after it is created. */
export const INVITE_TTL_MS = 72 * 3600 * 1000;

export type InviteStatus = 'accepted' | 'revoked' | 'expired' | 'open';

export interface InviteTimes {
  expiresAt: number;
  acceptedAt: number | null;
  revokedAt: number | null;
}

export function inviteExpiresAt(now: number): number {
  return now + INVITE_TTL_MS;
}

/** Precedence: accepted, then revoked, then expired iff `now >= expiresAt`, else open. */
export function inviteStatus(t: InviteTimes, now: number): InviteStatus {
  if (t.acceptedAt !== null) return 'accepted';
  if (t.revokedAt !== null) return 'revoked';
  return now >= t.expiresAt ? 'expired' : 'open';
}
