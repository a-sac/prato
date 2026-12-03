/**
 * HTTP surface of Better Auth (spec 011): the path allowlist, input validation, public error
 * normalization and the `/api/auth/*` mount. Everything except `mountAuth` is pure.
 */
import { type Context, type Env, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { sqlState } from '../http/errors.ts';
import { hasUnsafeNameChars } from '../http/text.ts';
import {
  type AuthConfig,
  type AuthEnv,
  isEmailShape,
  normalizeEmail,
  parseAuthConfig,
} from './config.ts';
import { isAllowedRedirectUri, withConsentPrompt, withDefaultResource } from './oauth-policy.ts';

export interface AuthPath {
  method: 'GET' | 'POST';
  /** Relative to `/api/auth`. */
  path: string;
}

/**
 * OAuth 2.1 authorization-server routes (013 AC11). Every other plugin route (userinfo,
 * introspect, end-session, continue, client and consent CRUD, admin, rotation, device, the JWT
 * plugin's `/token`) stays unreachable.
 */
export const OAUTH_PATHS: readonly AuthPath[] = [
  { method: 'GET', path: '/oauth2/authorize' },
  { method: 'POST', path: '/oauth2/consent' },
  { method: 'POST', path: '/oauth2/token' },
  { method: 'POST', path: '/oauth2/register' },
  { method: 'POST', path: '/oauth2/revoke' },
  { method: 'GET', path: '/oauth2/public-client' },
  { method: 'GET', path: '/jwks' },
];

export const REGISTER_PATH = '/oauth2/register';
export const AUTHORIZE_PATH = '/oauth2/authorize';
export const TOKEN_PATH = '/oauth2/token';
/** The SPA's consent page; OAuth errors with no usable redirect land on it (013a). */
export const CONSENT_PAGE = '/autorizar';

/** The only routes that reach Better Auth: 011's email + password routes and 013's OAuth ones. */
export const AUTH_PATHS: readonly AuthPath[] = [
  { method: 'POST', path: '/sign-up/email' },
  { method: 'POST', path: '/sign-in/email' },
  { method: 'POST', path: '/sign-out' },
  { method: 'GET', path: '/get-session' },
  ...OAUTH_PATHS,
];

export const SIGN_UP_PATH = '/sign-up/email';
export const SIGN_IN_PATH = '/sign-in/email';
export const AUTH_BASE_PATH = '/api/auth';

export function isAuthPath(method: string, path: string): boolean {
  return AUTH_PATHS.some((p) => p.method === method && p.path === path);
}

/** OAuth responses keep their RFC 6749 error bodies (`invalid_grant`, …) instead of 011's codes. */
export function isOAuthPath(path: string): boolean {
  return OAUTH_PATHS.some((p) => p.path === path);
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
  'OAUTH_REQUEST_INVALID',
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
  // It becomes `person.display_name`, which the other household member sees.
  if (hasUnsafeNameChars(name)) return { ok: false, code: 'INVALID_NAME' };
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
  // A tampered or expired signed OAuth query on sign-in (013): not a credentials failure.
  if (status === 400 && code === 'invalid_signature') {
    return { status, body: { code: 'OAUTH_REQUEST_INVALID' } };
  }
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
/** Autorizar sends the id of the person it showed; the server checks it against the session. */
export const CONSENT_USER_HEADER = 'x-prato-consent-user';
const CONSENT_PATH = '/oauth2/consent';

export interface AuthHandler {
  handler: (req: Request) => Promise<Response>;
  /** Allowlist cut-off on the request's session, run before `handler` (`authSessionGate`). */
  gate: (headers: Headers) => Promise<void>;
  /** The id of the request's session user (read without refreshing), or null without a session. */
  sessionUserId: (headers: Headers) => Promise<string | null>;
  /** The MCP resource (`mcpResource(config)`), the default `resource` on authorize. */
  mcpResource: string;
  /**
   * The refresh pre-check (`refreshGrantAllowed` in server/db/oauth-grants.ts): false (after
   * deleting the token) when a known refresh token has no consent in its lineage.
   */
  refreshGrantAllowed: (refreshToken: string) => Promise<boolean>;
}

/**
 * DCR fallback cap (013 AC6): registration answers 503 once this many DCR clients were created in
 * the last `DCR_CAP_WINDOW_S`. Best effort: a rolling window so anonymous registrations can never
 * lock DCR for good, checked in Better Auth's `before` hook (after its per-IP rate limiter) and
 * not atomic with the insert, so concurrent requests may overshoot slightly. CIMD is the primary
 * path and is never capped.
 */
export const MAX_DCR_CLIENTS = 50;
export const DCR_CAP_WINDOW_S = 24 * 60 * 60;
/** Registration bodies above this size are rejected before they are parsed. */
export const MAX_REGISTER_BODY_BYTES = 8 * 1024;
/** Every other `POST /api/auth/*` body above this size is rejected before it is read. */
export const MAX_AUTH_BODY_BYTES = 16 * 1024;

/**
 * The only client metadata a DCR registration may set (ADR-061). Anything else (`client_uri`,
 * `logo_uri`, `policy_uri`, `tos_uri`, `contacts`, `jwks`, `jwks_uri`, `backchannel_logout_uri`,
 * `post_logout_redirect_uris`, `software_*`, `metadata`, …) is dropped before Better Auth sees the
 * body, so an anonymous caller can never store a URI the server calls or the app links to.
 */
export const DCR_FIELDS = [
  'redirect_uris',
  'client_name',
  'grant_types',
  'response_types',
  'scope',
  'application_type',
  'token_endpoint_auth_method',
] as const;
/** `client_name` is shown on the consent screen. */
export const MAX_CLIENT_NAME_LENGTH = 100;

export type RegisterPrecheck =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: 400; error: 'invalid_redirect_uri' | 'invalid_client_metadata' };

const INVALID_METADATA = { ok: false, status: 400, error: 'invalid_client_metadata' } as const;

/**
 * Pure part of the `POST /oauth2/register` pre-check (AC5, AC6): the body must be a JSON object,
 * every `redirect_uris` entry must pass the redirect policy, `client_name` must be short plain
 * text, and the client must be public (`token_endpoint_auth_method` is `none`, injected when
 * absent, so no secret is ever issued). On success, `body` holds only `DCR_FIELDS`; the type
 * checks of those fields stay with Better Auth. No DB access: the DCR cap runs later.
 */
export function registerPrecheck(
  body: unknown,
  isAllowedRedirect: (uri: string) => boolean,
): RegisterPrecheck {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return INVALID_METADATA;
  const src: Record<string, unknown> = { ...body };
  const uris = src.redirect_uris;
  if (Array.isArray(uris) && uris.some((u) => typeof u !== 'string' || !isAllowedRedirect(u))) {
    return { ok: false, status: 400, error: 'invalid_redirect_uri' };
  }
  const name = src.client_name;
  if (
    name !== undefined &&
    (typeof name !== 'string' ||
      Array.from(name).length > MAX_CLIENT_NAME_LENGTH ||
      hasUnsafeNameChars(name))
  ) {
    return INVALID_METADATA;
  }
  const method = src.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none') return INVALID_METADATA;
  const out: Record<string, unknown> = {};
  for (const key of DCR_FIELDS) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  out.token_endpoint_auth_method = 'none';
  return { ok: true, body: out };
}

const NO_STORE = 'no-store';

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': NO_STORE, ...extra },
  });
}

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.clone().json();
    if (typeof body === 'object' && body !== null && 'code' in body) {
      return typeof body.code === 'string' ? body.code : undefined;
    }
    // OAuth plugin errors carry `error` only (`invalid_signature`).
    if (typeof body === 'object' && body !== null && 'error' in body) {
      return typeof body.error === 'string' ? body.error : undefined;
    }
  } catch {
    // Not JSON: no code.
  }
  return undefined;
}

/** `auth_internal[:<SQLSTATE>]`: never the error message, which can carry query params. */
export function internalLogLine(e: unknown): string {
  const code = sqlState(e);
  return code ? `auth_internal:${code}` : 'auth_internal';
}

async function normalize(path: string, res: Response): Promise<Response> {
  // The DCR cap's own 503 `temporarily_unavailable` (auth.ts) is not an internal error.
  const dcrCap = path === REGISTER_PATH && res.status === 503;
  if (res.status >= 500 && !dcrCap) {
    console.error('auth_internal');
    return json({ error: 'internal' }, 500);
  }
  if (res.status >= 400 && !isOAuthPath(path)) {
    const pub = publicAuthError(path, res.status, await errorCode(res));
    const retry = res.headers.get('x-retry-after');
    return json(
      pub.body,
      pub.status,
      pub.status === 429 && retry ? { 'x-retry-after': retry } : {},
    );
  }
  const out = new Response(res.body, res);
  // OAuth errors keep Better Auth's RFC 6749 body; every response is `no-store` (RFC 6749 §5.1).
  out.headers.set('cache-control', NO_STORE);
  for (const name of [...out.headers.keys()]) {
    if (name.startsWith('access-control-')) out.headers.delete(name);
  }
  return out;
}

/**
 * `GET /oauth2/authorize` always asks for consent and always names the MCP resource
 * (`withConsentPrompt`, `withDefaultResource`, ADR-061).
 */
function authorizeRequest(req: Request, resource: string): Request {
  const url = new URL(req.url);
  url.search = withDefaultResource(withConsentPrompt(url.search), resource);
  return new Request(url, req);
}

/** The register pre-check; on success, a copy of the request with the allowlisted body. */
async function precheckRegister(
  req: Request,
): Promise<{ ok: true; req: Request } | Extract<RegisterPrecheck, { ok: false }>> {
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    body = undefined;
  }
  const pre = registerPrecheck(body, isAllowedRedirectUri);
  if (!pre.ok) return pre;
  const headers = new Headers(req.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  return {
    ok: true,
    req: new Request(req.url, { method: req.method, headers, body: JSON.stringify(pre.body) }),
  };
}

/**
 * The `refresh_token` of a `grant_type=refresh_token` token request, read from a clone so Better
 * Auth still reads the body (already capped by `authLimit`). Null for any other grant or an
 * unreadable body, which Better Auth then answers itself.
 */
export async function refreshTokenOf(req: Request): Promise<string | null> {
  let params: Record<string, unknown>;
  try {
    const text = await req.clone().text();
    if ((req.headers.get('content-type') ?? '').includes('application/json')) {
      const body: unknown = JSON.parse(text);
      if (typeof body !== 'object' || body === null) return null;
      params = { ...body };
    } else {
      params = Object.fromEntries(new URLSearchParams(text));
    }
  } catch {
    return null;
  }
  const token = params.refresh_token;
  return params.grant_type === 'refresh_token' && typeof token === 'string' && token !== ''
    ? token
    : null;
}

/** The path relative to `/api/auth` (`''` outside it): the one value routing and limits use. */
function relativeAuthPath(url: string): string {
  const pathname = new URL(url).pathname;
  return pathname.startsWith(`${AUTH_BASE_PATH}/`) ? pathname.slice(AUTH_BASE_PATH.length) : '';
}

/**
 * The `/api/auth/*` sub-app (mount with `app.route('/auth', mountAuth(auth))` under `/api`):
 * 503 gate, 404 gate, the allowlist cut-off (ADR-048), then Better Auth with error normalization and `no-store`. CSRF is not
 * checked here: `originGuard` (server/http/origin.ts) runs first on every `/api/*` request and
 * is the only CSRF gate (ADR-048).
 */
export function mountAuth(auth: AuthHandler | null): Hono {
  const app = new Hono();
  // POST bodies are capped before they are read (013 AC6): registration at 8 KB, everything else
  // at 16 KB. Mounted on `/*` so the sub-app keeps exactly one route pattern (the public
  // `/api/auth/*`, route-coverage test).
  const registerLimit = bodyLimit({
    maxSize: MAX_REGISTER_BODY_BYTES,
    onError: () => json({ error: 'invalid_client_metadata' }, 400),
  });
  const authLimit = bodyLimit({
    maxSize: MAX_AUTH_BODY_BYTES,
    onError: (c) => {
      const path = relativeAuthPath(c.req.url);
      if (isOAuthPath(path)) {
        return json({ error: 'invalid_request', error_description: 'request body too large' }, 400);
      }
      // 011's `{ code }` contract on sign-in, sign-up and sign-out, like any other 400 there.
      const pub = publicAuthError(path, 400, undefined);
      return json(pub.body, pub.status);
    },
  });
  app.use('/*', (c: Context<Env, string>, next) => {
    if (c.req.method !== 'POST') return next();
    return relativeAuthPath(c.req.url) === REGISTER_PATH
      ? registerLimit(c, next)
      : authLimit(c, next);
  });
  app.all('/*', async (c) => {
    if (!auth) return json({ error: 'auth_unconfigured' }, 503);
    const path = relativeAuthPath(c.req.url);
    if (!isAuthPath(c.req.method, path)) return json({ error: 'not_found' }, 404);
    let res: Response;
    let req = c.req.raw;
    try {
      if (path === REGISTER_PATH) {
        const pre = await precheckRegister(req);
        if (!pre.ok) return json({ error: pre.error }, pre.status);
        req = pre.req;
      }
      if (path === TOKEN_PATH) {
        // Fail closed (013c): a refresh token whose consent was revoked never rotates, even
        // when a reconnect created a new consent after it.
        const token = await refreshTokenOf(req);
        if (token !== null && !(await auth.refreshGrantAllowed(token))) {
          return json({ error: 'invalid_grant', error_description: 'invalid refresh token' }, 400);
        }
      }
      await auth.gate(req.headers);
      if (path === CONSENT_PATH) {
        // Shared phone: the consent screen names one person. If the cookie now belongs to
        // someone else (another tab signed in), the code would be issued for them: refuse.
        const userId = await auth.sessionUserId(req.headers);
        if (userId !== null && req.headers.get(CONSENT_USER_HEADER) !== userId) {
          return json({ code: 'CONSENT_USER_MISMATCH' }, 409);
        }
      }
      res = await auth.handler(
        path === AUTHORIZE_PATH ? authorizeRequest(req, auth.mcpResource) : req,
      );
    } catch (e) {
      // Includes DB-backed rate-limiter failures, which run outside Better Auth's error hook.
      console.error(internalLogLine(e));
      return json({ error: 'internal' }, 500);
    }
    if (path === AUTHORIZE_PATH && res.status >= 400) {
      return authorizeErrorRedirect(res, auth.mcpResource);
    }
    return normalize(path, res);
  });
  return app;
}

/**
 * A `GET /oauth2/authorize` failure that Better Auth answered without a redirect (a document
 * fetch that failed, a spent fetch budget's 429, a 5xx) becomes a 302 to the SPA's consent page
 * with a fixed `error`, never the upstream text: `temporarily_unavailable` for 429 and 5xx,
 * `invalid_client` otherwise. `resource` is `${baseURL}/mcp`.
 */
function authorizeErrorRedirect(res: Response, resource: string): Response {
  if (res.status >= 500) console.error('auth_internal');
  const error =
    res.status === 429 || res.status >= 500 ? 'temporarily_unavailable' : 'invalid_client';
  const base = resource.slice(0, -'/mcp'.length);
  return new Response(null, {
    status: 302,
    headers: { location: `${base}${CONSENT_PAGE}?error=${error}`, 'cache-control': NO_STORE },
  });
}
