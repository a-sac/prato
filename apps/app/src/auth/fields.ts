/** Client-side checks for the auth forms (011b Entrar; 011d Criar conta). Returns catalog keys. */
import type { MessageKey } from '@/i18n';
import { checkName, checkPassword } from './limits.ts';

export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface FieldErrors {
  email?: MessageKey;
  password?: MessageKey;
}

export function emailError(email: string): MessageKey | undefined {
  if (email === '') return 'auth.fields.errors.emailRequired';
  return EMAIL_SHAPE.test(email) ? undefined : 'auth.fields.errors.emailInvalid';
}

export function validateCredentials(email: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  const e = emailError(email);
  if (e) errors.email = e;
  if (password === '') errors.password = 'auth.fields.errors.passwordRequired';
  return errors;
}

export interface SignUpFieldErrors extends FieldErrors {
  name?: MessageKey;
}

const NAME_KEYS = {
  required: 'auth.fields.errors.nameRequired',
  tooLong: 'auth.fields.errors.nameTooLong',
  invalid: 'auth.fields.errors.nameInvalid',
} as const;
const PASSWORD_KEYS = {
  tooShort: 'auth.fields.errors.passwordTooShort',
  tooLong: 'auth.fields.errors.passwordTooLong',
} as const;

export function validateSignUp(name: string, email: string, password: string): SignUpFieldErrors {
  const errors: SignUpFieldErrors = {};
  const n = checkName(name);
  if (n !== 'ok') errors.name = NAME_KEYS[n];
  const e = emailError(email);
  if (e) errors.email = e;
  const p = checkPassword(password);
  if (p !== 'ok') errors.password = PASSWORD_KEYS[p];
  return errors;
}
