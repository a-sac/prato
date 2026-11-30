/**
 * HTTP surface of Better Auth (spec 011): the path allowlist, input validation, public error
 * normalization and the `/api/auth/*` mount. Everything except `mountAuth` is pure.
 */
import { Hono } from 'hono';
import {
  type AuthConfig,
  type AuthEnv,
  isEmailShape,
  normalizeEmail,
  parseAuthConfig,
} from './config.ts';

export interface AuthPath {
  method: 'GET' | 'POST';
  /** Relative to `/api/auth`. */
  path: string;
}

/** The only routes that reach Better Auth. 013 extends this list (OAuth provider, MCP). */
export const AUTH_PATHS: readonly AuthPath[] = [
  { method: 'POST', path: '/sign-up/email' },
  { method: 'POST', path: '/sign-in/email' },
  { method: 'POST', path: '/sign-out' },
  { method: 'GET', path: '/get-session' },
];

export const SIGN_UP_PATH = '/sign-up/email';
export const SIGN_IN_PATH = '/sign-in/email';
export const AUTH_BASE_PATH = '/api/auth';

export function isAuthPath(method: string, path: string): boolean {
  return AUTH_PATHS.some((p) => p.method === method && p.path === path);
}

export const VALIDATION_CODES = [
  'INVALID_EMAIL',
  'PASSWORD_TOO_SHORT',
  'PASSWORD_TOO_LONG',
  'INVALID_NAME',
] as const;
export type ValidationCode = (typeof VALIDATION_CODES)[number];

export const PUBLIC_AUTH_CODES: readonly string[] = [
  ...VALIDATION_CODES,
  'SIGN_UP_UNAVAILABLE',
  'INVALID_EMAIL_OR_PASSWORD',
  'FORBIDDEN',
  'TOO_MANY_REQUESTS',
];

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
/** Same bounds as `person.display_name` (`char_length(btrim(...)) BETWEEN 1 AND 60`). */
export const MAX_NAME_LENGTH = 60;

export type CredentialsResult =
  | { ok: true; email: string; password: string; name?: string }
  | { ok: false; code: ValidationCode };

/**
 * AC4: validates a sign-up or sign-in body. The outcome depends only on the body, never on the
 * allowlist or the database, so validation errors cannot reveal which accounts exist.
 */
export function validateCredentials(body: unknown, signUp: boolean): CredentialsResult {
  const b: Record<string, unknown> = typeof body === 'object' && body !== null ? { ...body } : {};
  const email = typeof b.email === 'string' ? normalizeEmail(b.email) : '';
  if (!isEmailShape(email)) return { ok: false, code: 'INVALID_EMAIL' };
  const password = typeof b.password === 'string' ? b.password : '';
  if (password.length < MIN_PASSWORD_LENGTH) return { ok: false, code: 'PASSWORD_TOO_SHORT' };
  if (password.length > MAX_PASSWORD_LENGTH) return { ok: false, code: 'PASSWORD_TOO_LONG' };
  if (!signUp) return { ok: true, email, password };
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  // Code points, like Postgres `char_length`.
  const length = Array.from(name).length;
  if (length < 1 || length > MAX_NAME_LENGTH) return { ok: false, code: 'INVALID_NAME' };
  return { ok: true, email, password, name };
}

export interface PublicAuthError {
  status: number;
  body: { code: string };
}

/**
 * Maps any 4xx from Better Auth to a `{ code }`-only body. Sign-up failures that could reveal
 * whether an email is allowlisted or already registered all become SIGN_UP_UNAVAILABLE (400);
 * every other non-validation failure becomes INVALID_EMAIL_OR_PASSWORD (401).
 */
export function publicAuthError(
  path: string,
  status: number,
  code: string | undefined,
): PublicAuthError {
  if (status === 429) return { status, body: { code: 'TOO_MANY_REQUESTS' } };
  if (status === 403) return { status, body: { code: 'FORBIDDEN' } };
  if (status === 400 && (VALIDATION_CODES as readonly (string | undefined)[]).includes(code)) {
    return { status, body: { code: code ?? '' } };
  }
  if (path === SIGN_UP_PATH) return { status: 400, body: { code: 'SIGN_UP_UNAVAILABLE' } };
  return { status: 401, body: { code: 'INVALID_EMAIL_OR_PASSWORD' } };
}

/** Parses the env once per instance; logs only the reason code when auth is unconfigured. */
export function resolveAuthConfig(
  env: AuthEnv,
  log: (line: string) => void = console.error,
): AuthConfig | null {
  const r = parseAuthConfig(env);
  if (r.ok) return r.config;
  log(`auth_unconfigured:${r.reason}`);
  return null;
}

/** What `mountAuth` needs from a Better Auth instance. */
export interface AuthHandler {
  handler: (req: Request) => Promise<Response>;
  /** Exact origins allowed to POST; checked before Better Auth runs. */
  trustedOrigins?: readonly string[];
}

const NO_STORE = 'no-store';

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': NO_STORE, ...extra },
  });
}

/**
 * CSRF gate for POSTs, ahead of Better Auth's own checks (which run after `hooks.before`): a
 * cross-site fetch or an untrusted `Origin`/`Referer` never reaches the allowlist or the DB.
 */
function crossSite(req: Request, trusted: readonly string[]): boolean {
  if (req.method !== 'POST') return false;
  if (req.headers.get('sec-fetch-site') === 'cross-site') return true;
  const origin = req.headers.get('origin');
  if (origin !== null) return !trusted.includes(origin);
  const referer = req.headers.get('referer');
  if (referer === null) return false;
  try {
    return !trusted.includes(new URL(referer).origin);
  } catch {
    return true;
  }
}

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.clone().json();
    if (typeof body === 'object' && body !== null && 'code' in body) {
      return typeof body.code === 'string' ? body.code : undefined;
    }
  } catch {
    // Not JSON: no code.
  }
  return undefined;
}

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** `auth_internal[:<SQLSTATE>]`: never the error message, which can carry query params. */
export function internalLogLine(e: unknown): string {
  const cause: unknown = e instanceof Error ? e.cause : undefined;
  const code =
    typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
  return typeof code === 'string' && SQLSTATE.test(code)
    ? `auth_internal:${code}`
    : 'auth_internal';
}

async function normalize(path: string, res: Response): Promise<Response> {
  if (res.status >= 500) {
    console.error('auth_internal');
    return json({ error: 'internal' }, 500);
  }
  if (res.status >= 400) {
    const pub = publicAuthError(path, res.status, await errorCode(res));
    const retry = res.headers.get('x-retry-after');
    return json(
      pub.body,
      pub.status,
      pub.status === 429 && retry ? { 'x-retry-after': retry } : {},
    );
  }
  const out = new Response(res.body, res);
  out.headers.set('cache-control', NO_STORE);
  for (const name of [...out.headers.keys()]) {
    if (name.startsWith('access-control-')) out.headers.delete(name);
  }
  return out;
}

/**
 * The `/api/auth/*` sub-app (mount with `app.route('/auth', mountAuth(auth))` under `/api`):
 * 503 gate, 404 gate, CSRF gate, then Better Auth with error normalization and `no-store`.
 */
export function mountAuth(auth: AuthHandler | null): Hono {
  const app = new Hono();
  app.all('/*', async (c) => {
    if (!auth) return json({ error: 'auth_unconfigured' }, 503);
    const pathname = new URL(c.req.url).pathname;
    const path = pathname.startsWith(`${AUTH_BASE_PATH}/`)
      ? pathname.slice(AUTH_BASE_PATH.length)
      : '';
    if (!isAuthPath(c.req.method, path)) return json({ error: 'not_found' }, 404);
    if (crossSite(c.req.raw, auth.trustedOrigins ?? [])) return json({ code: 'FORBIDDEN' }, 403);
    let res: Response;
    try {
      res = await auth.handler(c.req.raw);
    } catch (e) {
      // Includes DB-backed rate-limiter failures, which run outside Better Auth's error hook.
      console.error(internalLogLine(e));
      return json({ error: 'internal' }, 500);
    }
    return normalize(path, res);
  });
  return app;
}
