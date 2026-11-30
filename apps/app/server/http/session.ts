/**
 * Session context for app routes (spec 011a, AC1–AC3, AC5). The caller's identity comes only from
 * a valid Better Auth session cookie: never from query, headers or body. A user removed from
 * `ALLOWED_EMAILS` has every session revoked on their next request, on app routes and on the
 * `/api/auth/*` mount alike (`revokeIfNotAllowlisted`, ADR-044).
 */
import type { MiddlewareHandler } from 'hono';
import { generateCookie } from 'hono/cookie';
import type { Auth } from '../auth/auth.ts';
import { type AuthConfig, isAllowedEmail } from '../auth/config.ts';
import { internalLogLine } from '../auth/http.ts';

/** The only user fields downstream code may read. */
export type SessionUser = Readonly<{ id: string; email: string; name: string }>;
export interface SessionVariables {
  user: SessionUser;
}
export interface SessionEnv {
  Variables: SessionVariables;
}

/**
 * `/api` routes that run without `requireSession`. `ALL /api/auth/*` is 011's Better Auth mount,
 * which has its own path allowlist. The route-coverage test fails on any other unauthenticated route.
 */
export const PUBLIC_ROUTES: readonly { method: string; path: string }[] = [
  { method: 'GET', path: '/api/health' },
  { method: 'ALL', path: '/api/auth/*' },
];

export const REVOKED_LOG_CODE = 'session_revoked_not_allowlisted';

const UNAUTHENTICATED = '{"error":"unauthenticated"}';

function plain(body: string, status: number, setCookies: readonly string[] = []): Response {
  const headers = new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store' });
  for (const c of setCookies) headers.append('set-cookie', c);
  return new Response(body, { status, headers });
}

type AuthCookie = Awaited<Auth['$context']>['authCookies']['sessionToken'];

/** `Set-Cookie` lines that expire the session cookies (Better Auth's `deleteSessionCookie` set). */
function expiredCookies(cookies: readonly AuthCookie[]): string[] {
  return cookies.map(({ name, attributes: a }) =>
    generateCookie(name, '', {
      path: a.path ?? '/',
      ...(a.domain ? { domain: a.domain } : {}),
      ...(a.secure ? { secure: true } : {}),
      ...(a.httpOnly ? { httpOnly: true } : {}),
      ...(a.sameSite ? { sameSite: a.sameSite } : {}),
      maxAge: 0,
    }),
  );
}

/**
 * Mount on `/api/*` after the public routes. `auth === null` (unconfigured) answers 503 without
 * touching the DB. Logs only `session_revoked_not_allowlisted` or a code-only internal error.
 */
export function requireSession(
  auth: Auth | null,
  config: AuthConfig | null,
): MiddlewareHandler<SessionEnv> {
  return async (c, next) => {
    if (!auth || !config) return plain('{"error":"auth_unconfigured"}', 503);
    let result: Awaited<ReturnType<typeof getSession>>;
    try {
      result = await getSession(auth, c.req.raw.headers);
    } catch (e) {
      console.error(internalLogLine(e));
      return plain('{"error":"internal"}', 500);
    }
    const { headers, response } = result;
    if (!response) return plain(UNAUTHENTICATED, 401);
    const { user } = response;

    try {
      if (await revokeIfNotAllowlisted(auth, config, user)) {
        const { sessionToken, sessionData, dontRememberToken } = (await auth.$context).authCookies;
        return plain(
          UNAUTHENTICATED,
          401,
          expiredCookies([sessionToken, sessionData, dontRememberToken]),
        );
      }
    } catch (e) {
      console.error(internalLogLine(e));
      return plain('{"error":"internal"}', 500);
    }

    // Sliding session: forward Better Auth's refreshed cookie.
    for (const cookie of headers.getSetCookie()) c.header('set-cookie', cookie, { append: true });
    c.header('cache-control', 'no-store');
    c.set('user', Object.freeze({ id: user.id, email: user.email, name: user.name }));
    await next();
  };
}

function getSession(auth: Auth, headers: Headers) {
  return auth.api.getSession({ headers, returnHeaders: true });
}

/**
 * The one allowlist cut-off (ADR-044): if `user` is no longer in `ALLOWED_EMAILS`, deletes every
 * session of theirs, logs `session_revoked_not_allowlisted` and returns true. Throws on DB errors.
 */
export async function revokeIfNotAllowlisted(
  auth: Auth,
  config: AuthConfig,
  user: Readonly<{ id: string; email: string }>,
): Promise<boolean> {
  if (isAllowedEmail(config, user.email)) return false;
  await (await auth.$context).internalAdapter.deleteUserSessions(user.id);
  console.error(REVOKED_LOG_CODE);
  return true;
}

/**
 * For `mountAuth`: runs the allowlist cut-off on the request's session before Better Auth sees it,
 * so `get-session` (and 013's OAuth authorize) never serve or slide a de-allowlisted user's
 * session. Reads without refreshing; Better Auth then finds no session and expires the cookie.
 */
export function authSessionGate(auth: Auth, config: AuthConfig) {
  return async (headers: Headers): Promise<void> => {
    if (!headers.get('cookie')) return;
    const session = await auth.api.getSession({ headers, query: { disableRefresh: true } });
    if (session) await revokeIfNotAllowlisted(auth, config, session.user);
  };
}
