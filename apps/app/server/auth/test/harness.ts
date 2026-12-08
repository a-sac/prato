/**
 * Synthetic auth test harness (spec 011): PGlite, a fixed 32-char secret, `https://prato.example`
 * and a cheap counting scrypt hasher so tests can prove every rejection costs a hash or verify (AC6).
 */
import { scryptSync } from 'node:crypto';
import { type AppOptions, createApp } from '../../app.ts';
import { testFoods } from '../../foods/test/foods.ts';
import type { Db } from '../../db/types.ts';
import { type ClientMetadataFetch, createAuth, type PasswordHasher } from '../auth.ts';
import type { AuthConfig } from '../config.ts';

export const ORIGIN = 'https://prato.example';
export const COOKIE_NAME = '__Secure-prato.session_token';
export const PASSWORD_A = 'senha-sintetica-A1';
export const PASSWORD_B = 'senha-sintetica-B2';
export const USER_A = { email: 'a@example.com', name: 'Pessoa A', password: PASSWORD_A };
export const USER_B = { email: 'b@example.com', name: 'Pessoa B', password: PASSWORD_B };

export const TEST_AUTH_CONFIG: AuthConfig = {
  environment: 'production',
  secret: 'x'.repeat(32),
  allowedEmails: [USER_A.email, USER_B.email],
  baseURL: ORIGIN,
  trustedOrigins: [ORIGIN],
};

export interface HashCalls {
  hash: number;
  verify: number;
}

export function countingHasher(): { calls: HashCalls; hasher: PasswordHasher } {
  const calls: HashCalls = { hash: 0, verify: 0 };
  // scrypt at a deliberately low cost: a real password KDF, cheap enough for thousands of test
  // sign-ins. Production uses Better Auth's default hasher (auth.ts), never this one.
  const digest = (p: string) =>
    `test$${scryptSync(p, 'prato-test-salt', 32, { N: 1024, r: 8, p: 1 }).toString('hex')}`;
  return {
    calls,
    hasher: {
      hash: (password) => {
        calls.hash++;
        return Promise.resolve(digest(password));
      },
      verify: ({ hash, password }) => {
        calls.verify++;
        return Promise.resolve(hash === digest(password));
      },
    },
  };
}

let ipCounter = 0;
/** A fresh documentation-range IP per call, so unrelated requests never share a rate-limit bucket. */
export function nextIp(): string {
  ipCounter++;
  return `10.${String((ipCounter >> 16) & 255)}.${String((ipCounter >> 8) & 255)}.${String(ipCounter & 255)}`;
}

export interface RequestOpts {
  cookie?: string;
  ip?: string;
  origin?: string | null;
  headers?: Record<string, string>;
}

export type TestApp = ReturnType<typeof createApp>;

export function authRequest(
  app: TestApp,
  method: string,
  path: string,
  body?: unknown,
  opts: RequestOpts = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    'x-forwarded-for': opts.ip ?? nextIp(),
    ...(opts.origin === null ? {} : { origin: opts.origin ?? ORIGIN }),
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(opts.cookie ? { cookie: opts.cookie } : {}),
    ...opts.headers,
  };
  return Promise.resolve(
    app.request(`${ORIGIN}/api/auth${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

/** `name=value` of the session cookie set by a response, or null. */
export function sessionCookie(res: Response): string | null {
  const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`));
  const pair = raw?.split(';')[0];
  return pair && pair !== `${COOKIE_NAME}=` ? pair : null;
}

/** Never reaches the network: any CIMD fetch a test did not stub is a 404. */
export const NO_NETWORK: ClientMetadataFetch = () =>
  Promise.resolve(new Response('not found', { status: 404 }));

export function createTestAuthApp(
  db: Db,
  overrides: Partial<AuthConfig> = {},
  appOptions: Pick<AppOptions, 'clock' | 'newId' | 'recipeReference'> & {
    fetchClientMetadata?: ClientMetadataFetch;
  } = {},
) {
  const { calls, hasher } = countingHasher();
  const config: AuthConfig = { ...TEST_AUTH_CONFIG, ...overrides };
  const { fetchClientMetadata = NO_NETWORK, ...rest } = appOptions;
  const app = createApp({
    ...rest,
    commit: 'test',
    foods: testFoods,
    db,
    auth: config,
    authOptions: { password: hasher, fetchClientMetadata },
  });
  return {
    app,
    calls,
    config,
    /** A separate Better Auth instance on the same DB and config, for direct adapter calls. */
    auth: () => createAuth(db, config, { password: hasher, fetchClientMetadata }),
    signUp: (u: { email: string; name: string; password: string }, opts?: RequestOpts) =>
      authRequest(app, 'POST', '/sign-up/email', u, opts),
    signIn: (u: { email: string; password: string }, opts?: RequestOpts) =>
      authRequest(app, 'POST', '/sign-in/email', { email: u.email, password: u.password }, opts),
    getSession: (cookie?: string, opts?: RequestOpts) =>
      authRequest(app, 'GET', '/get-session', undefined, {
        ...opts,
        ...(cookie ? { cookie } : {}),
      }),
  };
}
