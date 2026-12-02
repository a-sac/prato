/**
 * The single continuation point after authentication (spec 011b, AC2). 013a adds the `server`
 * branch: a signed OAuth query is present, so the form sent it (`oauth_query`) with the sign-in and
 * the server answered with where the authorization continues (the consent page). Entrar then
 * follows that URL and skips its own `next` redirect.
 */
import { safeNext } from './next.ts';

export type AfterAuth = { kind: 'app'; href: string } | { kind: 'server' };

export const HOME = '/hoje';
export const ENTRAR = '/entrar';

/**
 * Set by sign-out, cleared by `afterAuth`: while set, the signed-out redirect carries no `next`, so
 * Back to a protected tab never leaves the previous person's last screen in the Entrar URL.
 */
let justSignedOut = false;

export function markSignedOut(signedOut = true): void {
  justSignedOut = signedOut;
}

/**
 * True when `searchStr` carries a Better Auth signed OAuth query (`sig` plus the signed parameter
 * names). Only the server can tell whether it is valid.
 */
export function hasSignedOAuthQuery(searchStr: string): boolean {
  const q = new URLSearchParams(searchStr);
  return q.has('sig') && q.has('ba_param');
}

/**
 * The signed part of an OAuth query, as Better Auth's client builds `oauth_query`: `sig`, every
 * `ba_param` and the parameters it names, in page order. `undefined` without a signed query.
 */
export function signedOAuthQuery(searchStr: string): string | undefined {
  if (!hasSignedOAuthQuery(searchStr)) return undefined;
  const q = new URLSearchParams(searchStr);
  const names = new Set(q.getAll('ba_param'));
  const out = new URLSearchParams();
  for (const [key, value] of q) {
    if (key === 'sig' || key === 'ba_param' || names.has(key)) out.append(key, value);
  }
  return out.toString();
}

export function afterAuth(searchStr: string): AfterAuth {
  justSignedOut = false;
  if (hasSignedOAuthQuery(searchStr)) return { kind: 'server' };
  const next = new URLSearchParams(searchStr).get('next');
  return { kind: 'app', href: safeNext(next) ?? HOME };
}

/** Where a signed-out visitor goes: Entrar, with `next` unless the target is exactly `/hoje`. */
export function entrarRedirect(href: string) {
  return {
    to: ENTRAR,
    search: href === HOME || justSignedOut ? {} : { next: href },
    replace: true,
  } as const;
}
