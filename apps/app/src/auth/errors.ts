/**
 * Sign-in error → catalog key (spec 011b, AC7). Pure and total. Unknown email, wrong password and
 * removed-from-allowlist all map to one message; server `message` text is never used.
 */
import type { MessageKey } from '@/i18n';

export type SignInError = { status?: number; code?: unknown } | 'network';

export const SIGN_IN_ERROR_KEYS = [
  'auth.errors.invalidCredentials',
  'auth.errors.rateLimited',
  'auth.errors.forbidden',
  'auth.errors.unavailable',
  'auth.errors.offline',
  'auth.errors.generic',
  'auth.errors.oauthRequestInvalid',
  'auth.fields.errors.emailInvalid',
] as const satisfies readonly MessageKey[];

export type SignInErrorKey = (typeof SIGN_IN_ERROR_KEYS)[number];

const CREDENTIALS = new Set<unknown>([
  'INVALID_EMAIL_OR_PASSWORD',
  'PASSWORD_TOO_SHORT',
  'PASSWORD_TOO_LONG',
]);

export function signInErrorKey(e: SignInError): SignInErrorKey {
  if (e === 'network') return 'auth.errors.offline';
  switch (e.status) {
    case 429:
      return 'auth.errors.rateLimited';
    case 403:
      return 'auth.errors.forbidden';
    case 503:
      return 'auth.errors.unavailable';
  }
  if (CREDENTIALS.has(e.code)) return 'auth.errors.invalidCredentials';
  if (e.code === 'INVALID_EMAIL') return 'auth.fields.errors.emailInvalid';
  // 013a: a tampered or expired signed OAuth query sent with the sign-in.
  if (e.code === 'OAUTH_REQUEST_INVALID') return 'auth.errors.oauthRequestInvalid';
  return 'auth.errors.generic';
}

/** Sign-up error → catalog key (spec 011d, AC4). Same input as `signInErrorKey`. */
export type SignUpError = SignInError;

export const SIGN_UP_ERROR_KEYS = [
  'auth.errors.signUpUnavailable',
  'auth.errors.signUpRateLimited',
  'auth.errors.forbidden',
  'auth.errors.unavailable',
  'auth.errors.offline',
  'auth.errors.generic',
  'auth.fields.errors.emailInvalid',
  'auth.fields.errors.nameRequired',
  'auth.fields.errors.nameInvalid',
  'auth.fields.errors.passwordTooShort',
  'auth.fields.errors.passwordTooLong',
] as const satisfies readonly MessageKey[];

export type SignUpErrorKey = (typeof SIGN_UP_ERROR_KEYS)[number];

/** The sign-up keys that belong to one field rather than the form alert. */
export const SIGN_UP_FIELD_KEYS = {
  'auth.fields.errors.nameRequired': 'name',
  'auth.fields.errors.nameInvalid': 'name',
  'auth.fields.errors.emailInvalid': 'email',
  'auth.fields.errors.passwordTooShort': 'password',
  'auth.fields.errors.passwordTooLong': 'password',
} as const satisfies Partial<Record<SignUpErrorKey, 'name' | 'email' | 'password'>>;

const SIGN_UP_FIELD_CODES = new Map<unknown, SignUpErrorKey>([
  ['INVALID_EMAIL', 'auth.fields.errors.emailInvalid'],
  // The client already blocks empty and too-long names, so INVALID_NAME means disallowed characters.
  ['INVALID_NAME', 'auth.fields.errors.nameInvalid'],
  ['PASSWORD_TOO_SHORT', 'auth.fields.errors.passwordTooShort'],
  ['PASSWORD_TOO_LONG', 'auth.fields.errors.passwordTooLong'],
]);

/**
 * Taken and non-allowlisted emails both arrive as SIGN_UP_UNAVAILABLE and share one message, so the
 * screen never reveals which accounts exist or which emails are allowed.
 */
export function signUpErrorKey(e: SignUpError): SignUpErrorKey {
  if (e === 'network') return 'auth.errors.offline';
  if (e.code === 'SIGN_UP_UNAVAILABLE') return 'auth.errors.signUpUnavailable';
  switch (e.status) {
    case 429:
      return 'auth.errors.signUpRateLimited';
    case 403:
      return 'auth.errors.forbidden';
    case 503:
      return 'auth.errors.unavailable';
  }
  return SIGN_UP_FIELD_CODES.get(e.code) ?? 'auth.errors.generic';
}
