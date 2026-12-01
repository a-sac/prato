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
  return 'auth.errors.generic';
}
