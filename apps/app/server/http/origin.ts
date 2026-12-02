/**
 * Same-origin guard for every `/api/*` request, including `/api/auth/*` (spec 011a, AC4). It runs
 * before any session or DB access: CSRF defence that does not depend on SameSite alone.
 */
import type { MiddlewareHandler } from 'hono';
import type { AuthConfig } from '../auth/config.ts';

/** Exactly these methods skip the guard; anything else (including lowercase `post`) is guarded. */
export const SAFE_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS'];

export interface OriginExempt {
  method: string;
  /** Full pathname, matched exactly (no decoding, no trailing-slash folding). */
  path: string;
}

/**
 * The only bypass: 013's server-to-server OAuth endpoints (OAuth clients are not browsers on our
 * origin and send no `Origin`). They use no cookie: PKCE, the client and the refresh token are
 * the credentials. `consent` is not here: it needs the session cookie, so it keeps the guard.
 * Only a spec may extend it.
 */
export const ORIGIN_EXEMPT: readonly OriginExempt[] = [
  { method: 'POST', path: '/api/auth/oauth2/token' },
  { method: 'POST', path: '/api/auth/oauth2/register' },
  { method: 'POST', path: '/api/auth/oauth2/revoke' },
];

export interface OriginRequest {
  method: string;
  path: string;
  origin: string | undefined;
  secFetchSite: string | undefined;
}

/** Pure. `ok` for safe methods, exact exemptions, or an exact trusted `Origin` sent same-origin. */
export function checkOrigin(
  req: OriginRequest,
  trustedOrigins: readonly string[],
  exempt: readonly OriginExempt[],
): 'ok' | 'forbidden' {
  if (SAFE_METHODS.includes(req.method)) return 'ok';
  if (exempt.some((e) => e.method === req.method && e.path === req.path)) return 'ok';
  const trusted = req.origin !== undefined && trustedOrigins.includes(req.origin);
  const sameOrigin = req.secFetchSite === undefined || req.secFetchSite === 'same-origin';
  return trusted && sameOrigin ? 'ok' : 'forbidden';
}

function deny(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

/**
 * Mount on `/api/*` before everything else. With auth unconfigured (`config === null`), unsafe
 * methods fail closed with 503 (011 AC2). Logs nothing: header values never reach the logs.
 */
export function originGuard(config: AuthConfig | null): MiddlewareHandler {
  return async (c, next) => {
    if (SAFE_METHODS.includes(c.req.method)) return next();
    if (!config) return deny('{"error":"auth_unconfigured"}', 503);
    const verdict = checkOrigin(
      {
        method: c.req.method,
        path: new URL(c.req.url).pathname,
        origin: c.req.header('origin'),
        secFetchSite: c.req.header('sec-fetch-site'),
      },
      config.trustedOrigins,
      ORIGIN_EXEMPT,
    );
    if (verdict === 'forbidden') return deny('{"error":"forbidden_origin"}', 403);
    return next();
  };
}
