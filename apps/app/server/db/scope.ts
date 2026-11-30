import type * as schema from './schema.ts';

export type TableName = (typeof schema)[keyof typeof schema]['_']['name'];

/**
 * - `root`: the tenant boundary (only `household`).
 * - `household`: shared logistics; `household_id uuid NOT NULL` → household.
 * - `person`: private to one member; `person_id uuid NOT NULL` → person ON DELETE CASCADE.
 *   Always read through `scopedDb(session.personId)` (012).
 * - `system`: no person or household data at all; must also be in SYSTEM_TABLES.
 */
export type TableScope = 'root' | 'household' | 'person' | 'system';

export const TABLE_SCOPE: Record<TableName, TableScope> = {
  household: 'root',
  person: 'household',
  nutrition_profile: 'person',
  deploy_target: 'system',
};

/**
 * Allowlist of `system` tables, each with a one-line reason. Adding one needs review: it is the
 * only way to store rows without a person or household owner.
 */
export const SYSTEM_TABLES: readonly TableName[] = [
  'deploy_target', // deploy guard, no person or household data
];
