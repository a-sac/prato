/**
 * Synthetic helpers for app-route tests (spec 011a): requests to `/api/*` on the 011 harness, and
 * a household fixture whose persons are linked to signed-up users.
 */
import type { Db } from '../../db/types.ts';
import type { AppOptions } from '../../app.ts';
import { seedHouseholds, type SeedOptions, type SeededHouseholds } from '../../db/test/fixtures.ts';
import {
  createTestAuthApp,
  ORIGIN,
  sessionCookie,
  type TestApp,
  USER_A,
  USER_B,
} from '../../auth/test/harness.ts';
import type { ClientMetadataFetch } from '../../auth/auth.ts';
import { auth_user } from '../../db/schema.ts';
import { eq } from 'drizzle-orm';

export const USER_C = { email: 'c@example.com', name: 'Pessoa C', password: 'senha-sintetica-C3' };

export interface ApiOpts {
  cookie?: string | undefined;
  /** `null` omits the header; unsafe methods default to the trusted origin. */
  origin?: string | null;
  headers?: Record<string, string>;
  body?: unknown;
}

/** Anything that answers `app.request` (the app, or a hand-built Hono app in a test). */
export type Requester = Pick<TestApp, 'request'>;

export function api(
  app: Requester,
  method: string,
  path: string,
  opts: ApiOpts = {},
): Promise<Response> {
  const safe = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const origin = opts.origin === undefined ? (safe ? null : ORIGIN) : opts.origin;
  const headers: Record<string, string> = {
    ...(origin === null ? {} : { origin }),
    ...(opts.cookie ? { cookie: opts.cookie } : {}),
    ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
    ...opts.headers,
  };
  return Promise.resolve(
    app.request(`${ORIGIN}${path}`, {
      method,
      headers,
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    }),
  );
}

export async function userIdOf(db: Db, email: string): Promise<string> {
  const [u] = await db
    .select({ id: auth_user.id })
    .from(auth_user)
    .where(eq(auth_user.email, email));
  if (!u) throw new Error('no such user');
  return u.id;
}

export interface Household {
  h: ReturnType<typeof createTestAuthApp>;
  /** A second app instance with allowlist {c}, on the same DB (households are the tenant, ADR-018). */
  hc: ReturnType<typeof createTestAuthApp>;
  ids: SeededHouseholds;
  users: { a: string; b: string; c: string };
  cookies: { a: string; b: string; c: string };
}

export interface LinkedOptions {
  /** Injected into both app instances (clock, newId, a stub CIMD transport). */
  app?: Pick<AppOptions, 'clock' | 'newId' | 'recipeReference' | 'newSeed' | 'weekBank'> & {
    fetchClientMetadata?: ClientMetadataFetch;
  };
  fixedIds?: SeedOptions['fixedIds'];
}

/** A and B in H1 (allowlist {a, b}), C in H2 (allowlist {c}), each signed up and linked. */
export async function seedLinkedHouseholds(db: Db, opts: LinkedOptions = {}): Promise<Household> {
  const h = createTestAuthApp(db, {}, opts.app);
  const hc = createTestAuthApp(db, { allowedEmails: [USER_C.email] }, opts.app);
  const a = sessionCookie(await h.signUp(USER_A)) ?? '';
  const b = sessionCookie(await h.signUp(USER_B)) ?? '';
  const c = sessionCookie(await hc.signUp(USER_C)) ?? '';
  if (!a || !b || !c) throw new Error('sign-up failed');
  const users = {
    a: await userIdOf(db, USER_A.email),
    b: await userIdOf(db, USER_B.email),
    c: await userIdOf(db, USER_C.email),
  };
  const ids = await seedHouseholds(db, {
    users,
    ...(opts.fixedIds ? { fixedIds: opts.fixedIds } : {}),
  });
  return { h, hc, ids, users, cookies: { a, b, c } };
}
