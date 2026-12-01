import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  HOUSEHOLD_MAX_MEMBERS,
  INVITE_TTL_MS,
  inviteExpiresAt,
  inviteStatus,
  type InviteTimes,
} from './invite';

const RUNS = { numRuns: 300, seed: 12_001 };
const instant = fc.integer({ min: 0, max: 4_102_444_800_000 });
const optInstant = fc.option(instant, { nil: null });
const timesArb: fc.Arbitrary<InviteTimes> = fc.record({
  expiresAt: instant,
  acceptedAt: optInstant,
  revokedAt: optInstant,
});

describe('invite constants', () => {
  it('a household has at most two members and invites last 72 h', () => {
    expect(HOUSEHOLD_MAX_MEMBERS).toBe(2);
    expect(INVITE_TTL_MS).toBe(72 * 3600 * 1000);
  });
});

describe('D2 inviteExpiresAt', () => {
  it('is now + INVITE_TTL_MS', () => {
    fc.assert(
      fc.property(instant, (now) => inviteExpiresAt(now) - now === INVITE_TTL_MS),
      RUNS,
    );
  });
});

describe('D1 inviteStatus', () => {
  it('follows accepted > revoked > expired > open', () => {
    fc.assert(
      fc.property(timesArb, instant, (t, now) => {
        const s = inviteStatus(t, now);
        if (t.acceptedAt !== null) return s === 'accepted';
        if (t.revokedAt !== null) return s === 'revoked';
        return s === (now >= t.expiresAt ? 'expired' : 'open');
      }),
      RUNS,
    );
  });

  it('is monotone: once not open, it stays not open later', () => {
    fc.assert(
      fc.property(timesArb, instant, fc.nat(), (t, now, delta) => {
        fc.pre(inviteStatus(t, now) !== 'open');
        return inviteStatus(t, now + delta) !== 'open';
      }),
      RUNS,
    );
  });

  it('expires exactly at expiresAt', () => {
    const t = { expiresAt: 1000, acceptedAt: null, revokedAt: null };
    expect(inviteStatus(t, 999)).toBe('open');
    expect(inviteStatus(t, 1000)).toBe('expired');
  });
});
