import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hashInviteToken, inviteUrl, isInviteTokenShape, newInviteToken } from './invite-token.ts';

const RUNS = { numRuns: 200, seed: 12_010 };
const SHAPE = /^[A-Za-z0-9_-]{43}$/;
const B64URL = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_');

describe('T1 invite token', () => {
  it('newInviteToken is 32 random bytes as unpadded base64url', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const t = newInviteToken();
      expect(t).toMatch(SHAPE);
      expect(Buffer.from(t, 'base64url')).toHaveLength(32);
      expect(isInviteTokenShape(t)).toBe(true);
      seen.add(t);
    }
    expect(seen.size).toBe(200);
  });

  it('hashInviteToken is sha256 hex and deterministic', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const h = hashInviteToken(s);
        return (
          /^[0-9a-f]{64}$/.test(h) &&
          h === hashInviteToken(s) &&
          h === createHash('sha256').update(s).digest('hex')
        );
      }),
      RUNS,
    );
  });

  it('isInviteTokenShape accepts exactly 43 base64url characters', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: fc.constantFrom(...B64URL), minLength: 43, maxLength: 43 }),
        (s) => isInviteTokenShape(s),
      ),
      RUNS,
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (s) => {
        fc.pre(!SHAPE.test(s));
        return !isInviteTokenShape(s);
      }),
      RUNS,
    );
    fc.assert(
      fc.property(
        fc.string({ unit: fc.constantFrom(...B64URL), minLength: 0, maxLength: 80 }),
        (s) => isInviteTokenShape(s) === (s.length === 43),
      ),
      RUNS,
    );
    expect(isInviteTokenShape(`${'a'.repeat(42)}=`)).toBe(false);
    expect(isInviteTokenShape(`${'a'.repeat(42)}\n`)).toBe(false);
  });

  it('inviteUrl puts the token in the fragment of the configured base URL', () => {
    expect(inviteUrl('https://prato.example', 'abc')).toBe('https://prato.example/convite#abc');
  });
});
