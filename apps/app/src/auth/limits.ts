import { isPlainText } from '@prato/domain';

/**
 * Sign-up limits and pure client checks (spec 011d, AC2/AC3). Mirrors 011's server constants in
 * `server/auth/http.ts`; `server/auth/limits-parity.test.ts` fails if they drift. The server stays
 * the authority. Only imports the pure domain, so the server tsconfig can include this file.
 */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_NAME_LENGTH = 60;

/** Safari's `passwordrules` hint, built from the limits. */
export const PASSWORD_RULES = `minlength: ${String(MIN_PASSWORD_LENGTH)}; maxlength: ${String(MAX_PASSWORD_LENGTH)};`;

export type NameCheck = 'ok' | 'required' | 'tooLong' | 'invalid';
export type PasswordCheck = 'ok' | 'tooShort' | 'tooLong';

/**
 * Like the server: trimmed, measured in code points (Postgres `char_length`), and single-line
 * plain text (`isPlainText`: no control or format characters, incl. ZWJ).
 */
export function checkName(raw: string): NameCheck {
  const length = Array.from(raw.trim()).length;
  if (length < 1) return 'required';
  if (length > MAX_NAME_LENGTH) return 'tooLong';
  if (!isPlainText(raw.trim())) return 'invalid';
  return 'ok';
}

/** Like the server: UTF-16 length, never trimmed. */
export function checkPassword(password: string): PasswordCheck {
  if (password.length < MIN_PASSWORD_LENGTH) return 'tooShort';
  if (password.length > MAX_PASSWORD_LENGTH) return 'tooLong';
  return 'ok';
}
