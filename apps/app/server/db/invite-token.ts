/**
 * Invite token helpers (spec 012a). Pure apart from `crypto`. The token and its hash live only in
 * local variables: never in errors, logs or thrown messages.
 */
import { createHash } from 'node:crypto';

const TOKEN_BYTES = 32;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** 256 random bits as unpadded base64url (43 characters). */
export function newInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
  return Buffer.from(bytes).toString('base64url');
}

/** `sha256(token)` as 64 lowercase hex characters; the only form that is stored. */
export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isInviteTokenShape(s: unknown): s is string {
  return typeof s === 'string' && TOKEN_SHAPE.test(s);
}

/** The link the owner shares. `baseURL` comes from `AuthConfig`, never from request headers. */
export function inviteUrl(baseURL: string, token: string): string {
  return `${baseURL}/convite#${token}`;
}
