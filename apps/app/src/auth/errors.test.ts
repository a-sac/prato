import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import { SIGN_IN_ERROR_KEYS, signInErrorKey } from './errors.ts';

describe('signInErrorKey', () => {
  it.each([
    [{ status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' }, 'auth.errors.invalidCredentials'],
    [{ status: 400, code: 'PASSWORD_TOO_SHORT' }, 'auth.errors.invalidCredentials'],
    [{ status: 400, code: 'PASSWORD_TOO_LONG' }, 'auth.errors.invalidCredentials'],
    [{ status: 401, code: 'PASSWORD_TOO_SHORT' }, 'auth.errors.invalidCredentials'],
    [{ status: 400, code: 'INVALID_EMAIL' }, 'auth.fields.errors.emailInvalid'],
    [{ status: 429 }, 'auth.errors.rateLimited'],
    [{ status: 429, code: 'INVALID_EMAIL' }, 'auth.errors.rateLimited'],
    [{ status: 403, code: 'forbidden_origin' }, 'auth.errors.forbidden'],
    [{ status: 503, code: 'auth_unconfigured' }, 'auth.errors.unavailable'],
    ['network', 'auth.errors.offline'],
    [{ status: 500 }, 'auth.errors.generic'],
    [{ status: 401, code: 'SOMETHING_ELSE' }, 'auth.errors.generic'],
    [{}, 'auth.errors.generic'],
  ] as const)('%j → %s', (e, key) => {
    expect(signInErrorKey(e)).toBe(key);
  });

  it('is total and only returns catalog keys, never text derived from code', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant('network' as const),
          fc.record(
            {
              status: fc.oneof(
                fc.integer({ min: 0, max: 999 }),
                fc.constantFrom(401, 403, 429, 503),
              ),
              code: fc.oneof(fc.string(), fc.anything()),
            },
            { requiredKeys: [] },
          ),
        ),
        (e) => {
          const key = signInErrorKey(e);
          expect(SIGN_IN_ERROR_KEYS).toContain(key);
          expect(t(key).length).toBeGreaterThan(0);
        },
      ),
      { numRuns: 500, seed: 11_007 },
    );
  });
});
