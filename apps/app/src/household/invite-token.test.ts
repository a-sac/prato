import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  INVITE_STORAGE_KEY,
  type TokenStorage,
  captureInviteToken,
  clearPendingInvite,
  pendingInvite,
} from './invite-token.ts';

/** In-memory `sessionStorage` stand-in. */
function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const storage: TokenStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
  return { storage, map };
}

const throwing: TokenStorage = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('QuotaExceededError');
  },
  removeItem: () => {
    throw new Error('SecurityError');
  },
};

const VALID = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN_-0';
const tokenChar = fc.constantFrom(
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.split(''),
);
const validToken = fc.string({ unit: tokenChar, minLength: 43, maxLength: 43 });

describe('captureInviteToken (AC4)', () => {
  it('stores a 43-char base64url token, with or without the leading #', () => {
    expect(VALID).toHaveLength(43);
    for (const hash of [VALID, `#${VALID}`]) {
      const { storage, map } = memoryStorage();
      captureInviteToken(hash, storage);
      expect(map.get(INVITE_STORAGE_KEY)).toBe(VALID);
      expect(pendingInvite(storage)).toBe(VALID);
    }
  });

  it.each(['', '#', `${VALID}x`, VALID.slice(1), `${VALID.slice(1)}=`, `${VALID.slice(1)}.`])(
    'removes any stored token for the malformed hash %j',
    (hash) => {
      const { storage, map } = memoryStorage({ [INVITE_STORAGE_KEY]: VALID });
      captureInviteToken(hash, storage);
      expect(map.has(INVITE_STORAGE_KEY)).toBe(false);
    },
  );

  it('T1: never throws, stores iff the shape matches, and stores exactly the hash minus #', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          validToken,
          validToken.map((v) => `#${v}`),
        ),
        fc.option(fc.string(), { nil: undefined }),
        (hash, previous) => {
          const { storage, map } = memoryStorage(
            previous === undefined ? {} : { [INVITE_STORAGE_KEY]: previous },
          );
          captureInviteToken(hash, storage);
          const bare = hash.startsWith('#') ? hash.slice(1) : hash;
          if (/^[A-Za-z0-9_-]{43}$/.test(bare)) expect(map.get(INVITE_STORAGE_KEY)).toBe(bare);
          else expect(map.has(INVITE_STORAGE_KEY)).toBe(false);
          expect([...map.keys()].every((k) => k === INVITE_STORAGE_KEY)).toBe(true);
        },
      ),
      { numRuns: 500, seed: 12_031 },
    );
  });

  it('a throwing or missing storage never throws', () => {
    expect(() => {
      captureInviteToken(VALID, throwing);
    }).not.toThrow();
    expect(pendingInvite(throwing)).toBeNull();
    expect(() => {
      clearPendingInvite(throwing);
    }).not.toThrow();
    expect(() => {
      captureInviteToken(VALID, null);
    }).not.toThrow();
    expect(pendingInvite(null)).toBeNull();
  });
});

describe('pendingInvite / clearPendingInvite', () => {
  it('a stored value that is not token-shaped is not pending', () => {
    const { storage } = memoryStorage({ [INVITE_STORAGE_KEY]: 'not-a-token' });
    expect(pendingInvite(storage)).toBeNull();
  });

  it('clear removes only the invite key', () => {
    const { storage, map } = memoryStorage({ [INVITE_STORAGE_KEY]: VALID, other: '1' });
    clearPendingInvite(storage);
    expect([...map.entries()]).toEqual([['other', '1']]);
  });
});
