import type { DietCategory } from '@prato/domain';
import type * as schema from './schema.ts';

export type TableName = (typeof schema)[keyof typeof schema]['_']['name'];

/**
 * - `root`: the tenant boundary (only `household`).
 * - `household`: shared logistics; `household_id uuid NOT NULL` → household.
 * - `person`: private to one member; `person_id uuid NOT NULL` → person ON DELETE CASCADE.
 *   Read and written only through `scopedDb(scope).own` (012).
 * - `user`: belongs to one login (Better Auth, spec 011); `user_id uuid NOT NULL` → auth_user
 *   ON DELETE CASCADE. Read only by Better Auth and session code.
 * - `system`: no person or household data at all; must also be in SYSTEM_TABLES.
 */
export type TableScope = 'root' | 'household' | 'person' | 'user' | 'system';

export const TABLE_SCOPE = {
  household: 'root',
  person: 'household',
  household_invite: 'household',
  recipe: 'household',
  nutrition_profile: 'person',
  household_context: 'household',
  person_context: 'person',
  deploy_target: 'system',
  auth_user: 'system',
  auth_session: 'user',
  auth_account: 'user',
  auth_verification: 'system',
  auth_rate_limit: 'system',
} as const satisfies Record<TableName, TableScope>;

type Scoped<S extends TableScope> = {
  [K in keyof typeof TABLE_SCOPE]: (typeof TABLE_SCOPE)[K] extends S ? K : never;
}[keyof typeof TABLE_SCOPE];

/**
 * Household-scoped tables that `scopedDb(scope).shared` must never expose, each with a reason.
 * They are reached only through fixed projections or trusted-zone modules in `server/db`.
 */
export const SHARED_EXCLUDED = [
  'person', // identity rows (user_id); read only through sdb.members(), written by onboarding.ts
  'household_invite', // holds secret hashes and an email; only server/db/invites.ts may touch it
] as const satisfies readonly Scoped<'household'>[];

/** Person-private tables: `sdb.own` filters and forces `person_id` (012). */
export type PersonTableName = Scoped<'person'>;
/**
 * Which sharing category gates the other member's read of a person table (spec 012b, 012d).
 * `'self'` is never readable by the other member; a list is readable when any listed category is
 * shared (`measurements` counts only at `full`; at `trend` only `sdb.peer.trend` answers).
 */
export type PeerCategory = DietCategory | readonly DietCategory[] | 'self';

/**
 * Every person table, classified. A new person table fails typecheck until it is listed here.
 * When in doubt, `'self'` (ADR-033).
 */
export const PEER_CATEGORY = {
  nutrition_profile: 'self', // fixed by spec 012b
  person_context: 'self', // 029 private modes (sick, freeMeal), ADR-016
} as const satisfies Record<PersonTableName, PeerCategory>;

/** Household-shared tables: `sdb.shared` filters and forces `household_id` (012). */
export type SharedTableName = Exclude<Scoped<'household'>, (typeof SHARED_EXCLUDED)[number]>;

/** Every table reachable through `scopedDb` (`PersonTableName | SharedTableName`). */
export type ScopedTableName = Exclude<
  Scoped<'person' | 'household'>,
  (typeof SHARED_EXCLUDED)[number]
>;

function namesOf<S extends TableScope>(scope: S): Scoped<S>[] {
  return (Object.keys(TABLE_SCOPE) as (keyof typeof TABLE_SCOPE)[]).filter(
    (t): t is Scoped<S> => TABLE_SCOPE[t] === scope,
  );
}

export const PERSON_TABLES: readonly PersonTableName[] = namesOf('person');
export const SHARED_TABLES: readonly SharedTableName[] = namesOf('household').filter(
  (t): t is SharedTableName => !(SHARED_EXCLUDED as readonly string[]).includes(t),
);

/**
 * Allowlist of `system` tables, each with a one-line reason. Adding one needs review: it is the
 * only way to store rows without a person or household owner.
 */
export const SYSTEM_TABLES: readonly TableName[] = [
  'deploy_target', // deploy guard, no person or household data
  'auth_user', // identity, read only by Better Auth
  'auth_verification', // unused until email flows
  'auth_rate_limit', // per-IP counters
];
