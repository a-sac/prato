/**
 * Better Auth instance (spec 011, ADR-039): email + password, gated by the 1–2 email allowlist,
 * DB-backed rate limiting, 30-day sliding sessions without a cookie cache. 013 only appends
 * `plugins` and extends `AUTH_PATHS`.
 */
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import * as authSchema from '../db/auth-schema.ts';
import type { Db } from '../db/types.ts';
import { type AuthConfig, isAllowedEmail } from './config.ts';
import {
  AUTH_BASE_PATH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  validateCredentials,
} from './http.ts';

export interface PasswordHasher {
  hash: (password: string) => Promise<string>;
  verify: (data: { hash: string; password: string }) => Promise<boolean>;
}

export interface CreateAuthOptions {
  /** Test seam (counting hasher); production uses Better Auth's default scrypt. */
  password?: PasswordHasher;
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
  },
} as const;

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
    onAPIError: { throw: true },
    plugins: [],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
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
