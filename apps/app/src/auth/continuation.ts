/**
 * The single continuation point after authentication (spec 011b, AC2). 013a adds the `server`
 * branch: a signed OAuth query is present, `oauthProviderClient()` performs the redirect and Entrar
 * does not navigate.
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

export function afterAuth(searchStr: string): AfterAuth {
  justSignedOut = false;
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
