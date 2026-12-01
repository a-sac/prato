/** Client-side checks for the auth forms (011b Entrar; 011d reuses them). Returns catalog keys. */
import type { MessageKey } from '@/i18n';

export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface FieldErrors {
  email?: MessageKey;
  password?: MessageKey;
}

export function validateCredentials(email: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  if (email === '') errors.email = 'auth.fields.errors.emailRequired';
  else if (!EMAIL_SHAPE.test(email)) errors.email = 'auth.fields.errors.emailInvalid';
  if (password === '') errors.password = 'auth.fields.errors.passwordRequired';
  return errors;
}
