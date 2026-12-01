import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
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
 * The shared household context document (spec 029b, ADR-016/017): logistics both members edit.
 * `doc` is untrusted until `loadHouseholdContext` validates it; `rev` is the compare-and-swap
 * counter of the write loop.
 */
export const householdContext = pgTable(
  'household_context',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    doc: jsonb('doc').$type<unknown>().notNull(),
    rev: integer('rev').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'household_context_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    unique('household_context_household_id_key').on(t.householdId),
    check('household_context_rev_check', sql`${t.rev} >= 0`),
    check('household_context_doc_check', sql`jsonb_typeof(${t.doc}) = 'object'`),
  ],
);

/** One member's private context document (`sick`, `freeMeal`; spec 029b). Same shape as above. */
export const personContext = pgTable(
  'person_context',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    doc: jsonb('doc').$type<unknown>().notNull(),
    rev: integer('rev').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'person_context_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    unique('person_context_person_id_key').on(t.personId),
    check('person_context_rev_check', sql`${t.rev} >= 0`),
    check('person_context_doc_check', sql`jsonb_typeof(${t.doc}) = 'object'`),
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
