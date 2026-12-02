/**
 * Synthetic in-process API for e2e and `pnpm dev` (spec 011c, ADR-031): the unchanged `createApp`
 * on a fresh in-memory PGlite with synthetic allowlisted users. A and B are registered, C is left
 * for 011d's sign-up journey. Never shipped: `smoke-output.ts` fails the build if the production
 * function bundle contains PGlite or `SYNTHETIC_MARKER`. Reads no env and logs nothing.
 */
import { SYNTHETIC_SECRET, USER_A, USER_B, USER_C } from '../e2e/users.ts';
import { createApp } from './app.ts';
import { createAuth } from './auth/auth.ts';
import type { AuthConfig } from './auth/config.ts';
import { createTestDb } from './db/test/pglite.ts';

export interface SyntheticApiOptions {
  /** `http://localhost:<port>` or `http://127.0.0.1:<port>`; nothing else. */
  origin: string;
  /** Absolute path of `server/db/migrations`. */
  migrationsFolder: string;
}

const LOOPBACK_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):(\d{1,5})$/;

export function isLoopbackOrigin(origin: string): boolean {
  const m = LOOPBACK_ORIGIN.exec(origin);
  const port = Number(m?.[1]);
  return m !== null && port >= 1 && port <= 65535;
}

export async function createSyntheticApi({ origin, migrationsFolder }: SyntheticApiOptions) {
  if (!isLoopbackOrigin(origin)) throw new Error('synthetic API: loopback origin only');
  const { db } = await createTestDb({ migrationsFolder });
  const auth: AuthConfig = {
    environment: 'local',
    secret: SYNTHETIC_SECRET,
    baseURL: origin,
    trustedOrigins: [origin],
    allowedEmails: [USER_A.email, USER_B.email, USER_C.email],
  };
  // 011's hooks and the default scrypt: no direct auth_* inserts, no test hasher.
  const seeder = createAuth(db, auth);
  for (const user of [USER_A, USER_B]) await seeder.api.signUpEmail({ body: user });
  return createApp({ commit: 'e2e', db, auth });
}
