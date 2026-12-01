import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { auth_user } from './auth-schema.ts';

// Every table: uuid id, timestamptz created_at/updated_at. Every table must be classified in
// scope.ts (TABLE_SCOPE); scope.test.ts enforces it. Migrations are expand-only (ADR-023).

const id = () => uuid('id').primaryKey().defaultRandom();
const timestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => sql`now()`),
});

export const household = pgTable(
  'household',
  {
    id: id(),
    name: text('name'),
    ...timestamps(),
  },
  (t) => [check('household_name_check', sql`char_length(${t.name}) <= 80`)],
);

export const person = pgTable(
  'person',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    role: text('role', { enum: ['owner', 'partner'] }).notNull(),
    displayName: text('display_name').notNull(),
    /**
     * Identity link (spec 011a): nullable, unique, ON DELETE RESTRICT. Never projected to clients
     * other than through `readMe`; 066 defines explicit account deletion.
     */
    userId: uuid('user_id'),
    /**
     * Sharing prefs (spec 012b, ADR-020 + ADR-033): what the other member may see about this person.
     * Read only through `members()`, written only by the person themself through `setSharing`.
     * `share_measurements` has no CHECK (expand-only lint); it is validated on write and read
     * through `toMeasurementLevel` (fail closed).
     */
    sharePersonalMeals: boolean('share_personal_meals').notNull().default(true),
    sharePortions: boolean('share_portions').notNull().default(true),
    sharePlan: boolean('share_plan').notNull().default(false),
    shareGoals: boolean('share_goals').notNull().default(false),
    shareLogs: boolean('share_logs').notNull().default(false),
    shareSupplements: boolean('share_supplements').notNull().default(false),
    shareTraining: boolean('share_training').notNull().default(false),
    shareMeasurements: text('share_measurements').notNull().default('off'),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'person_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'person_user_id_fkey',
      columns: [t.userId],
      foreignColumns: [auth_user.id],
    }).onDelete('restrict'),
    unique('person_user_id_key').on(t.userId),
    unique('person_household_role_key').on(t.householdId, t.role),
    check('person_role_check', sql`${t.role} IN ('owner', 'partner')`),
    check('person_display_name_check', sql`char_length(btrim(${t.displayName})) BETWEEN 1 AND 60`),
  ],
);

/** 0..1 per person; the anchor that 022 and 025b extend. */
export const nutritionProfile = pgTable(
  'nutrition_profile',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'nutrition_profile_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    unique('nutrition_profile_person_id_key').on(t.personId),
  ],
);

/**
 * Deploy guard (spec 010a, `system` scope): which Vercel environment owns this database host. The
 * primary key ties one host hash to exactly one environment. Stores no plaintext host and no person
 * or household data; written only by `scripts/db-migrate.ts`.
 */
export const deployTarget = pgTable(
  'deploy_target',
  {
    hostSha256: text('host_sha256').primaryKey(),
    vercelEnv: text('vercel_env', { enum: ['production', 'preview'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('deploy_target_host_sha256_check', sql`${t.hostSha256} ~ '^[0-9a-f]{64}$'`),
    check('deploy_target_vercel_env_check', sql`${t.vercelEnv} IN ('production', 'preview')`),
  ],
);

// Better Auth tables (spec 011), generated into auth-schema.ts by `pnpm auth:schema`. Only the
// tables are re-exported; relations stay in auth-schema.ts.
export {
  auth_account,
  auth_rate_limit,
  auth_session,
  auth_user,
  auth_verification,
} from './auth-schema.ts';
