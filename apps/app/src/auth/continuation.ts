/**
 * The single continuation point after authentication (spec 011b, AC2). 013a adds the `server`
 * branch: a signed OAuth query is present, `oauthProviderClient()` performs the redirect and Entrar
 * does not navigate.
 */
import { safeNext } from './next.ts';

export type AfterAuth = { kind: 'app'; href: string } | { kind: 'server' };

export const HOME = '/hoje';

export function afterAuth(searchStr: string): AfterAuth {
  const next = new URLSearchParams(searchStr).get('next');
  return { kind: 'app', href: safeNext(next) ?? HOME };
}

/** Where a signed-out visitor goes: Entrar, with `next` unless the target is exactly `/hoje`. */
export function entrarRedirect(href: string) {
  return {
    to: '/entrar',
    search: href === HOME ? {} : { next: href },
    replace: true,
  } as const;
}
