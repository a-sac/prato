import type * as schema from './schema.ts';

export type TableName = (typeof schema)[keyof typeof schema]['_']['name'];

/**
 * - `root`: the tenant boundary (only `household`).
 * - `household`: shared logistics; `household_id uuid NOT NULL` → household.
 * - `person`: private to one member; `person_id uuid NOT NULL` → person ON DELETE CASCADE.
 *   Always read through `scopedDb(session.personId)` (012).
 * - `user`: belongs to one login (Better Auth, spec 011); `user_id uuid NOT NULL` → auth_user
 *   ON DELETE CASCADE. Read only by Better Auth and session code.
 * - `system`: no person or household data at all; must also be in SYSTEM_TABLES.
 */
export type TableScope = 'root' | 'household' | 'person' | 'user' | 'system';

export const TABLE_SCOPE: Record<TableName, TableScope> = {
  household: 'root',
  person: 'household',
  nutrition_profile: 'person',
  deploy_target: 'system',
  auth_user: 'system',
  auth_session: 'user',
  auth_account: 'user',
  auth_verification: 'system',
  auth_rate_limit: 'system',
};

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
