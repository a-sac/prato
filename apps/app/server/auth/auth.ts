/**
 * Better Auth instance (spec 011, ADR-040): email + password, gated by the 1–2 email allowlist,
 * DB-backed rate limiting, 30-day sliding sessions without a cookie cache. 013 (ADR-061) adds the
 * OAuth 2.1 authorization server for MCP: `jwt()` + `mcp()` + CIMD (`cimdWithPolicy`), with no OIDC.
 */
import { type CimdOptions, createCimdClientDiscovery } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import { extendOAuthProvider } from '@better-auth/oauth-provider';
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { jwt } from 'better-auth/plugins';
import * as authSchema from '../db/auth-schema.ts';
import { countDcrClients } from '../db/oauth-clients.ts';
import { revokeOrphanTokens } from '../db/oauth-grants.ts';
import type { Db } from '../db/types.ts';
import { type AuthConfig, isAllowedEmail } from './config.ts';
import {
  AUTH_BASE_PATH,
  CONSENT_PAGE,
  DCR_CAP_WINDOW_S,
  MAX_DCR_CLIENTS,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  REGISTER_PATH,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  validateCredentials,
} from './http.ts';
import {
  CLAUDE_CIMD_CLIENT_IDS,
  isAllowedRedirectUri,
  isMetadataDocumentUrlAllowed,
  urlHost,
} from './oauth-policy.ts';

export interface PasswordHasher {
  hash: (password: string) => Promise<string>;
  verify: (data: { hash: string; password: string }) => Promise<boolean>;
}

/** Fetches a Client ID Metadata Document (`@better-auth/cimd/node` in production). */
export type ClientMetadataFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Response | Promise<Response>;

export interface CreateAuthOptions {
  /** Test seam (counting hasher); production uses Better Auth's default scrypt. */
  password?: PasswordHasher;
  /** Test seam (stub CIMD documents, no network); production uses the SSRF-safe transport. */
  fetchClientMetadata?: ClientMetadataFetch;
  /** Test seam (counts calls); production counts recent DCR clients in `oauth_client`. */
  countDcrClients?: () => Promise<number>;
}

const DAY_S = 24 * 60 * 60;
export const SESSION_EXPIRES_IN_S = 30 * DAY_S;
export const SESSION_UPDATE_AGE_S = DAY_S;

export const RATE_LIMIT_RULES = {
  window: 60,
  max: 100,
  customRules: {
    [SIGN_IN_PATH]: { window: 60, max: 5 },
    [SIGN_UP_PATH]: { window: 3600, max: 3 },
    // Unauthenticated DCR (013 AC6); the cap's COUNT runs only once this limiter has passed.
    [REGISTER_PATH]: { window: 60, max: 5 },
  },
} as const;

/** OAuth scopes (013 AC1): one app scope plus `offline_access`; no OIDC scopes, no identity. */
export const OAUTH_SCOPES = ['prato', 'offline_access'] as const;
export const ACCESS_TOKEN_EXPIRES_IN_S = 3600;
export const REFRESH_TOKEN_EXPIRES_IN_S = 30 * DAY_S;
export const CODE_EXPIRES_IN_S = 600;
export const LOGIN_PAGE = '/entrar';
const CONSENT_PATH = '/oauth2/consent';
export { CONSENT_PAGE };

/** The MCP resource (RFC 8707 audience) and the issuer, both from 011's static `baseURL`. */
export function mcpResource(config: Pick<AuthConfig, 'baseURL'>): string {
  return `${config.baseURL}/mcp`;
}
export function oauthIssuer(config: Pick<AuthConfig, 'baseURL'>): string {
  return `${config.baseURL}${AUTH_BASE_PATH}`;
}

/** Logs only the level and, for errors, the error class or SQLSTATE: never messages or values. */
function codeOnlyLog(level: string, _message: string, ...args: unknown[]): void {
  const err = args.find((a): a is Error => a instanceof Error);
  const code = err && 'code' in err && typeof err.code === 'string' ? err.code : err?.name;
  console.error(code ? `auth_${level}:${code}` : `auth_${level}`);
}

/** Resolves a user's current email inside the active Better Auth transaction, if any. */
export type UserEmailLookup = (userId: string) => Promise<string | null>;

export function authOptions(
  db: Db,
  config: AuthConfig,
  userEmail: UserEmailLookup,
  opts: CreateAuthOptions = {},
) {
  const allowed = (email: string) => isAllowedEmail(config, email);
  const countDcr = opts.countDcrClients ?? (() => countDcrClients(db, DCR_CAP_WINDOW_S));

  return {
    appName: 'Prato',
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema, transaction: true }),
    basePath: AUTH_BASE_PATH,
    baseURL: config.baseURL,
    trustedOrigins: [...config.trustedOrigins],
    secret: config.secret,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      autoSignIn: true,
      requireEmailVerification: false,
      ...(opts.password ? { password: opts.password } : {}),
    },
    session: {
      modelName: 'auth_session',
      expiresIn: SESSION_EXPIRES_IN_S,
      updateAge: SESSION_UPDATE_AGE_S,
      cookieCache: { enabled: false },
    },
    user: { modelName: 'auth_user' },
    account: { modelName: 'auth_account' },
    verification: { modelName: 'auth_verification' },
    advanced: {
      cookiePrefix: 'prato',
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
      // Explicit: Better Auth skips origin and CSRF checks by default under NODE_ENV=test, which
      // would let tests pass on behaviour production does not have.
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      modelName: 'auth_rate_limit',
      window: RATE_LIMIT_RULES.window,
      max: RATE_LIMIT_RULES.max,
      customRules: { ...RATE_LIMIT_RULES.customRules },
    },
    telemetry: { enabled: false },
    logger: { level: 'error', log: codeOnlyLog },
    // Rethrow unexpected errors to mountAuth, which logs a code only. Without `throw`, better-call
    // prints the whole error (a DrizzleQueryError's message carries the query params: emails,
    // session tokens, IPs). APIErrors still become responses inside better-call.
    // OAuth errors with no usable redirect (a rejected `redirect_uri`, an unknown client) land on
    // the SPA's `/autorizar` invalid state (013a), never on a JSON 404 under `/api/auth`.
    onAPIError: { throw: true, errorURL: `${config.baseURL}${CONSENT_PAGE}` },
    // `/token` is the JWT plugin's session-to-JWT endpoint: never exposed (013 AC11).
    disabledPaths: ['/token'],
    plugins: oauthPlugins(config, opts.fetchClientMetadata ?? fetchClientMetadataResource),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === REGISTER_PATH) {
          // DCR cap (013 AC6): hooks run after Better Auth's rate limiter, so a throttled caller
          // never reaches this COUNT.
          if ((await countDcr()) >= MAX_DCR_CLIENTS) {
            throw new APIError('SERVICE_UNAVAILABLE', { error: 'temporarily_unavailable' });
          }
          return;
        }
        const signUp = ctx.path === SIGN_UP_PATH;
        if (!signUp && ctx.path !== SIGN_IN_PATH) return;
        const v = validateCredentials(ctx.body, signUp);
        if (!v.ok) throw new APIError('BAD_REQUEST', { code: v.code, message: v.code });
        const rejection = signUp
          ? new APIError('BAD_REQUEST', {
              code: 'SIGN_UP_UNAVAILABLE',
              message: 'SIGN_UP_UNAVAILABLE',
            })
          : new APIError('UNAUTHORIZED', {
              code: 'INVALID_EMAIL_OR_PASSWORD',
              message: 'INVALID_EMAIL_OR_PASSWORD',
            });
        const taken =
          signUp &&
          allowed(v.email) &&
          (await ctx.context.internalAdapter.findUserByEmail(v.email)) !== null;
        if (!allowed(v.email) || taken) {
          // Same cost as a real attempt (AC6).
          await ctx.context.password.hash(v.password);
          throw rejection;
        }
        const body = { ...(ctx.body as Record<string, unknown>), email: v.email };
        return { context: { body: signUp ? { ...body, name: v.name } : body } };
      }),
      // A reconnect's new consent revokes any token older than it (013c): Better Auth's code and
      // refresh grants never read `oauth_consent`, so a token that outlived a revoke would
      // otherwise come back to life once the same client is consented again.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== CONSENT_PATH) return;
        const session = await getSessionFromCtx(ctx);
        if (session) await revokeOrphanTokens(db, session.user.id, new Date());
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: (user) => Promise.resolve(allowed(user.email) ? undefined : false),
        },
      },
      session: {
        create: {
          before: async (session) => {
            const email = await userEmail(session.userId);
            return email !== null && allowed(email) ? undefined : false;
          },
        },
      },
    },
  } satisfies BetterAuthOptions;
}

/**
 * How long a stored CIMD client keeps working after its last successful validation
 * (`metadataStaleIfError`). It only covers a transient fetch failure (claude.ai down, a timeout,
 * a 5xx): a refusal because the fetch budget is spent is served from the stored client only
 * within 5 minutes of such a transient failure. Keeping the budget for the real client is the job
 * of `cimdWithPolicy`, `CIMD_MIN_FETCH_INTERVAL_S` and `withPinnedCacheFloor`.
 */
export const CIMD_STALE_IF_ERROR = '12h';

/**
 * After a failed fetch of one client id, `@better-auth/cimd` refuses to fetch it again for this
 * long (`metadataFetchPolicy.minimumFetchInterval`, failed fetches only). A pinned claude.ai URL
 * whose document fails (a 404, an invalid document) and was never stored is then fetched at most
 * once a minute however many anonymous requests name it, instead of spending the per-origin budget
 * (30/min, shared by both pinned URLs) the real client's refresh needs.
 */
export const CIMD_MIN_FETCH_INTERVAL_S = 60;

/**
 * The shortest time a pinned claude.ai document stays cached (`withPinnedCacheFloor`). Still
 * capped by `metadataRevalidationInterval` (60 min).
 */
export const PINNED_CIMD_MIN_CACHE_S = 300;

const DIGITS = /^\d+$/;

/**
 * The freshness headers of a pinned document's 200 or 304 with a lifetime of at least `floorS`:
 * `cache-control: max-age=<max(floorS, origin lifetime)>`, without `age`, `date`, `expires` or a
 * `vary: *`. `no-store`, `no-cache`, `private`, a malformed max-age or an `Expires`-only lifetime
 * count as 0 s. Validators (`etag`, `last-modified`) and every other header are kept.
 */
export function flooredCacheHeaders(headers: Headers, floorS: number): Headers {
  const directives = new Map<string, string>();
  for (const raw of (headers.get('cache-control') ?? '').split(',')) {
    const [name = '', ...value] = raw.trim().split('=');
    if (name !== '')
      directives.set(name.toLowerCase(), value.join('=').trim().replace(/^"|"$/g, ''));
  }
  const uncacheable = ['no-store', 'no-cache', 'private'].some((d) => directives.has(d));
  const maxAge = directives.get('s-maxage') ?? directives.get('max-age');
  const age = headers.get('age') ?? '0';
  const lifetime =
    !uncacheable && maxAge !== undefined && DIGITS.test(maxAge) && DIGITS.test(age)
      ? Number(maxAge) - Number(age)
      : 0;
  const out = new Headers(headers);
  out.set('cache-control', `max-age=${String(Math.max(floorS, lifetime))}`);
  for (const name of ['age', 'date', 'expires']) out.delete(name);
  if ((out.get('vary') ?? '').split(',').some((f) => f.trim() === '*')) out.delete('vary');
  return out;
}

/**
 * The CIMD transport with a cache-lifetime floor for the pinned claude.ai URLs (ADR-061): a pinned
 * document served uncacheable (`no-store`, `no-cache`, `private`, `max-age=0`, `vary: *`) would
 * otherwise be fetched again on every anonymous request naming it, spending the per-origin budget
 * the real client needs. Only freshness headers change: the body, status, validators and every
 * check `@better-auth/cimd` runs on the document are untouched. Redirects, errors and other URLs
 * pass through as is.
 */
export function withPinnedCacheFloor(
  fetchMetadata: ClientMetadataFetch,
  pinned: readonly string[],
  floorS: number,
): ClientMetadataFetch {
  return async (input, init) => {
    const res = await fetchMetadata(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (!pinned.includes(url) || res.redirected || (res.status !== 200 && res.status !== 304)) {
      return res;
    }
    return new Response(res.status === 304 ? null : res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: flooredCacheHeaders(res.headers, floorS),
    });
  };
}

/** A DNS name is at most 253 characters: longer logged hosts are attacker padding. */
const MAX_LOGGED_HOST_LENGTH = 253;

/**
 * The CIMD URL policy (`isMetadataDocumentUrlAllowed`) for `config`, logging only the (truncated)
 * host of a rejected URL. `cimdWithPolicy` runs it once per client resolution.
 */
export function cimdUrlPolicy(config: Pick<AuthConfig, 'environment'>): (url: string) => boolean {
  return (url) => {
    if (isMetadataDocumentUrlAllowed(url, config.environment)) return true;
    const host = urlHost(url).slice(0, MAX_LOGGED_HOST_LENGTH);
    console.error(JSON.stringify({ code: 'cimd_host_rejected', host }));
    return false;
  };
}

/**
 * `cimd()` with Prato's URL policy enforced at client resolution (013 AC6, ADR-061). The
 * oauth-provider's `getClient` asks `matches(clientId)` before `resolve`, wherever the request
 * carried the id (authorize query, form body, the signed `oauth_query` of consent and sign-in,
 * Basic credentials, client assertion), so a disallowed URL is an unknown client before
 * `@better-auth/cimd` takes a fetch permit: such requests never spend the per-origin or global
 * fetch budget. Requests naming an allowed (pinned) URL still can; that spend is bounded by
 * `CIMD_MIN_FETCH_INTERVAL_S` (failing documents) and `withPinnedCacheFloor` (uncacheable ones),
 * not prevented (ADR-061 residual). Same wiring as `cimd()`'s own `init`.
 */
export function cimdWithPolicy(
  options: CimdOptions,
  policy: (url: string) => boolean,
): BetterAuthPlugin {
  const discovery = createCimdClientDiscovery(options);
  return {
    id: 'cimd',
    init(ctx) {
      extendOAuthProvider(ctx, {
        clientDiscovery: {
          ...discovery,
          matches: (clientId: unknown) =>
            typeof clientId === 'string' && discovery.matches(clientId) && policy(clientId),
        },
      });
    },
  };
}

function oauthPlugins(config: AuthConfig, fetchMetadata: ClientMetadataFetch) {
  const resource = mcpResource(config);
  return [
    jwt({ disableSettingJwtHeader: true, schema: { jwks: { modelName: 'auth_jwks' } } }),
    mcp({
      resource,
      scopes: [...OAUTH_SCOPES],
      grantTypes: ['authorization_code', 'refresh_token'],
      resources: [{ identifier: resource, allowedScopes: [...OAUTH_SCOPES] }],
      loginPage: LOGIN_PAGE,
      consentPage: CONSENT_PAGE,
      accessTokenExpiresIn: ACCESS_TOKEN_EXPIRES_IN_S,
      refreshTokenExpiresIn: REFRESH_TOKEN_EXPIRES_IN_S,
      codeExpiresIn: CODE_EXPIRES_IN_S,
      refreshTokenReuseInterval: 0,
      validateRedirectUri: (uri, _registered, ok) => ok && isAllowedRedirectUri(uri),
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: 'infer',
      clientRegistrationDefaultScopes: [...OAUTH_SCOPES],
      clientRegistrationAllowedScopes: [...OAUTH_SCOPES],
      // Table names match the Drizzle exports (schema-parity test).
      schema: {
        oauthClient: { modelName: 'oauth_client' },
        oauthResource: { modelName: 'oauth_resource' },
        oauthClientResource: { modelName: 'oauth_client_resource' },
        oauthRefreshToken: { modelName: 'oauth_refresh_token' },
        oauthAccessToken: { modelName: 'oauth_access_token' },
        oauthConsent: { modelName: 'oauth_consent' },
        oauthClientAssertion: { modelName: 'oauth_client_assertion' },
      },
    }),
    cimdWithPolicy(
      {
        fetchClientMetadataResource: withPinnedCacheFloor(
          fetchMetadata,
          CLAUDE_CIMD_CLIENT_IDS,
          PINNED_CIMD_MIN_CACHE_S,
        ),
        metadataProfile: 'mcp-2026-07-28',
        metadataStaleIfError: CIMD_STALE_IF_ERROR,
        metadataFetchPolicy: { minimumFetchInterval: CIMD_MIN_FETCH_INTERVAL_S },
        // Defence in depth only (no log): `matches` already refused every disallowed URL.
        isMetadataDocumentUrlAllowed: (url) =>
          isMetadataDocumentUrlAllowed(url, config.environment),
      },
      cimdUrlPolicy(config),
    ),
  ];
}

export function createAuth(db: Db, config: AuthConfig, opts: CreateAuthOptions = {}) {
  // The lookup goes through Better Auth's internal adapter so it joins the open sign-up
  // transaction (a separate query would not see the new user, and deadlocks on PGlite).
  const ref: { auth?: { $context: Promise<{ internalAdapter: InternalLookup }> } } = {};
  const userEmail: UserEmailLookup = async (userId) => {
    if (!ref.auth) return null;
    const user = await (await ref.auth.$context).internalAdapter.findUserById(userId);
    return user?.email ?? null;
  };
  const auth = betterAuth(authOptions(db, config, userEmail, opts));
  ref.auth = auth;
  return auth;
}

interface InternalLookup {
  findUserById: (userId: string) => Promise<{ email: string } | null>;
}

export type Auth = ReturnType<typeof createAuth>;
