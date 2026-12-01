import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import {
  SIGN_IN_ERROR_KEYS,
  SIGN_UP_ERROR_KEYS,
  signInErrorKey,
  signUpErrorKey,
} from './errors.ts';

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

const anyError = fc.oneof(
  fc.constant('network' as const),
  fc.record(
    {
      status: fc.oneof(fc.integer({ min: 0, max: 999 }), fc.constantFrom(400, 401, 403, 429, 503)),
      code: fc.oneof(
        fc.string(),
        fc.anything(),
        fc.constantFrom(
          'SIGN_UP_UNAVAILABLE',
          'INVALID_EMAIL',
          'INVALID_NAME',
          'PASSWORD_TOO_SHORT',
          'PASSWORD_TOO_LONG',
        ),
      ),
      message: fc.string(),
    },
    { requiredKeys: [] },
  ),
);

describe('signUpErrorKey (011d AC4)', () => {
  it.each([
    [{ status: 400, code: 'SIGN_UP_UNAVAILABLE' }, 'auth.errors.signUpUnavailable'],
    [{ status: 400, code: 'INVALID_EMAIL' }, 'auth.fields.errors.emailInvalid'],
    [{ status: 400, code: 'INVALID_NAME' }, 'auth.fields.errors.nameRequired'],
    [{ status: 400, code: 'PASSWORD_TOO_SHORT' }, 'auth.fields.errors.passwordTooShort'],
    [{ status: 400, code: 'PASSWORD_TOO_LONG' }, 'auth.fields.errors.passwordTooLong'],
    [{ status: 429 }, 'auth.errors.signUpRateLimited'],
    [{ status: 403, code: 'forbidden_origin' }, 'auth.errors.forbidden'],
    [{ status: 503, code: 'auth_unconfigured' }, 'auth.errors.unavailable'],
    ['network', 'auth.errors.offline'],
    [{ status: 500 }, 'auth.errors.generic'],
    [{ status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' }, 'auth.errors.generic'],
    [{}, 'auth.errors.generic'],
  ] as const)('%j → %s', (e, key) => {
    expect(signUpErrorKey(e)).toBe(key);
  });

  it('is total and only returns catalog keys from the AC4 table', () => {
    fc.assert(
      fc.property(anyError, (e) => {
        const key = signUpErrorKey(e);
        expect(SIGN_UP_ERROR_KEYS).toContain(key);
        expect(t(key, { min: 12, max: 128 }).length).toBeGreaterThan(0);
      }),
      { numRuns: 500, seed: 11_011 },
    );
  });

  it('SIGN_UP_UNAVAILABLE maps to one key whatever its other fields', () => {
    fc.assert(
      fc.property(
        fc.record(
          { status: fc.integer({ min: 0, max: 999 }), message: fc.string(), extra: fc.anything() },
          { requiredKeys: [] },
        ),
        (rest) => {
          const e = { ...rest, code: 'SIGN_UP_UNAVAILABLE' };
          expect(signUpErrorKey(e)).toBe('auth.errors.signUpUnavailable');
        },
      ),
      { numRuns: 300, seed: 11_012 },
    );
  });
});
