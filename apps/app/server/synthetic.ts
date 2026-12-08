/**
 * Synthetic in-process API for e2e and `pnpm dev` (spec 011c, ADR-031): the unchanged `createApp`
 * on a fresh in-memory PGlite with synthetic allowlisted users a–f@example.com. A (owner) and B
 * (partner) share one household, seeded through the real onboarding and invite functions (012c,
 * ADR-063); D, E and F are registered with no household; C is left for 011d's sign-up journey.
 * Never shipped: `smoke-output.ts` fails the build if the production function bundle contains
 * PGlite or `SYNTHETIC_MARKER`. Reads no env and logs nothing.
 */
import { SYNTHETIC_SECRET, USER_A, USER_B, USER_C, USER_D, USER_E, USER_F } from '../e2e/users.ts';
import { createApp } from './app.ts';
import { createAuth } from './auth/auth.ts';
import type { AuthConfig } from './auth/config.ts';
import { acceptInvite } from './db/invites.ts';
import { createFoodData } from './foods/data.ts';
import { createHousehold } from './db/onboarding.ts';
import { resolveScope, scopedDb } from './db/scoped.ts';
import { createTestDb } from './db/test/pglite.ts';
import type { Db } from './db/types.ts';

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
    allowedEmails: [USER_A, USER_B, USER_C, USER_D, USER_E, USER_F].map((u) => u.email),
  };
  // 011's hooks and the default scrypt: no direct auth_* inserts, no test hasher.
  const seeder = createAuth(db, auth);
  const ids: string[] = [];
  for (const user of [USER_A, USER_B, USER_D, USER_E, USER_F]) {
    const { user: created } = await seeder.api.signUpEmail({ body: user });
    ids.push(created.id);
  }
  const [a, b] = ids;
  if (!a || !b) throw new Error('synthetic API: seeding failed');
  await seedHousehold(db, { ...USER_A, id: a }, { ...USER_B, id: b });
  return createApp({ commit: 'e2e', foods: createFoodData(null), db, auth });
}

type SeedUser = Readonly<{ id: string; email: string; name: string }>;

/** A creates a household, invites B and B accepts: the same functions the API routes use. */
async function seedHousehold(db: Db, owner: SeedUser, partner: SeedUser): Promise<void> {
  const clock = () => new Date();
  const created = await createHousehold(db, owner, {}, clock);
  const scope = created.ok ? await resolveScope(db, owner.id) : null;
  if (!scope) throw new Error('synthetic API: household seeding failed');
  const invite = await scopedDb(db, scope, clock).invites.create(partner.email);
  if (!invite.ok) throw new Error('synthetic API: invite seeding failed');
  const accepted = await acceptInvite(db, partner, { token: invite.token }, clock);
  if (!accepted.ok) throw new Error('synthetic API: invite seeding failed');
}
