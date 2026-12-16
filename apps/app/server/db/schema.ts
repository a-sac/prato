import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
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
    /**
     * Usual portion (spec 031b, facet `portion`): the subject's own row only, never in `members()`.
     * Read only through `toPortionPref` (fail closed); validated on write by `parsePortionPref`
     * (no CHECK, expand-only lint). Quarter steps are exact in binary floating point.
     */
    portionScale: doublePrecision('portion_scale').notNull().default(1),
    /**
     * Reheated leftovers (spec 032b): the subject's own row only, never in `members()`, `peer` or
     * MCP. Read through `toLeftoverPref` (a non-boolean reads as `true`); no CHECK (expand-only).
     */
    eatsLeftovers: boolean('eats_leftovers').notNull().default(true),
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
 * A person's dietitian plan versions (spec 022, ADR-027/037). `content` is 020's
 * `PlanRulesContent`, always `validatePlanRules`-clean before any write. One open draft and one
 * active version per person are enforced here, not only in the domain. Written only by
 * `server/plan-rules/store.ts` through `sdb.own` (drafts); activation is app-only (023).
 */
export const planRulesVersion = pgTable(
  'plan_rules_version',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    version: integer('version').notNull(),
    status: text('status', { enum: ['draft', 'active', 'superseded'] }).notNull(),
    basedOn: integer('based_on'),
    source: text('source', { enum: ['pdf', 'images', 'manual', 'claude'] }).notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    content: jsonb('content').$type<unknown>().notNull(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'plan_rules_version_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    unique('plan_rules_version_person_version_key').on(t.personId, t.version),
    uniqueIndex('plan_rules_version_one_draft_key')
      .on(t.personId)
      .where(sql`${t.status} = 'draft'`),
    uniqueIndex('plan_rules_version_one_active_key')
      .on(t.personId)
      .where(sql`${t.status} = 'active'`),
    check('plan_rules_version_version_check', sql`${t.version} >= 1`),
    check('plan_rules_version_status_check', sql`${t.status} IN ('draft', 'active', 'superseded')`),
    check(
      'plan_rules_version_source_check',
      sql`${t.source} IN ('pdf', 'images', 'manual', 'claude')`,
    ),
    check(
      'plan_rules_version_active_check',
      sql`${t.status} <> 'active' OR (${t.activatedAt} IS NOT NULL AND ${t.effectiveFrom} IS NOT NULL)`,
    ),
    check(
      'plan_rules_version_draft_check',
      sql`${t.status} <> 'draft' OR ${t.activatedAt} IS NULL`,
    ),
  ],
);

/**
 * A person's supplements (spec 025f, ADR-039). `spec` is 025's `SupplementSpec`, always
 * `validateSupplementSpec`-clean before any write and re-validated on read; `name_key` is
 * `supplementKey(name)`, unique among active items. `source` is set only by the app. Stopped items
 * stay for history. Reached only through `sdb.own` by `server/supplements/store.ts`.
 */
export const supplement = pgTable(
  'supplement',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    spec: jsonb('spec').$type<unknown>().notNull(),
    nameKey: text('name_key').notNull(),
    source: text('source', { enum: ['dietitian', 'otherProfessional', 'self'] }).notNull(),
    stoppedOn: date('stopped_on', { mode: 'string' }),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'supplement_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    // The target of supplement_log's composite FK: a log can only point at its own person's item.
    unique('supplement_id_person_id_key').on(t.id, t.personId),
    uniqueIndex('supplement_person_active_name_key')
      .on(t.personId, t.nameKey)
      .where(sql`${t.stoppedOn} IS NULL`),
    check('supplement_spec_check', sql`jsonb_typeof(${t.spec}) = 'object'`),
    check(
      'supplement_source_check',
      sql`${t.source} IN ('dietitian', 'otherProfessional', 'self')`,
    ),
  ],
);

/**
 * One log per supplement per day (spec 025f): taken or skipped; no row means unlogged, never
 * "missed". The composite FK makes a log pointing at another person's item impossible.
 */
export const supplementLog = pgTable(
  'supplement_log',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    supplementId: uuid('supplement_id').notNull(),
    takenOn: date('taken_on', { mode: 'string' }).notNull(),
    status: text('status', { enum: ['taken', 'skipped'] }).notNull(),
    source: text('source', { enum: ['app', 'claude'] }).notNull(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'supplement_log_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'supplement_log_supplement_person_fkey',
      columns: [t.supplementId, t.personId],
      foreignColumns: [supplement.id, supplement.personId],
    }).onDelete('cascade'),
    unique('supplement_log_supplement_day_key').on(t.supplementId, t.takenOn),
    check('supplement_log_status_check', sql`${t.status} IN ('taken', 'skipped')`),
    check('supplement_log_source_check', sql`${t.source} IN ('app', 'claude')`),
  ],
);

/**
 * Household invite (spec 012a, ADR-020): only `sha256(token)` is stored, bound to the invitee's
 * normalized email, 72 h, single use. At most one open (not accepted, not revoked) invite per
 * household. Touched only by `server/db/invites.ts`; never exposed through `sdb.shared`.
 */
export const householdInvite = pgTable(
  'household_invite',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    createdByPersonId: uuid('created_by_person_id').notNull(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedByPersonId: uuid('accepted_by_person_id'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'household_invite_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'household_invite_created_by_person_id_fkey',
      columns: [t.createdByPersonId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'household_invite_accepted_by_person_id_fkey',
      columns: [t.acceptedByPersonId],
      foreignColumns: [person.id],
    }).onDelete('set null'),
    unique('household_invite_token_hash_key').on(t.tokenHash),
    uniqueIndex('household_invite_one_open_key')
      .on(t.householdId)
      .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
    check(
      'household_invite_email_check',
      sql`char_length(${t.email}) <= 254 AND ${t.email} = lower(btrim(${t.email}))`,
    ),
    check('household_invite_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'household_invite_final_check',
      sql`NOT (${t.acceptedAt} IS NOT NULL AND ${t.revokedAt} IS NOT NULL)`,
    ),
    check(
      'household_invite_accepted_by_check',
      sql`${t.acceptedByPersonId} IS NULL OR ${t.acceptedAt} IS NOT NULL`,
    ),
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
 * Household recipe repertoire (spec 026a, ADR-059): one validated jsonb document per recipe.
 * `content` is always `validateRecipe`-clean (checked by the route before any write); `name_key`
 * is the normalised name for uniqueness; `rev` is the compare-and-swap counter; archiving is soft
 * (`archived_at`) so old weeks and logs still resolve. Household scope, reached only via `sdb.shared`.
 */
export const recipe = pgTable(
  'recipe',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    content: jsonb('content').notNull(),
    nameKey: text('name_key').notNull(),
    origin: text('origin', { enum: ['own', 'bank', 'claude'] })
      .notNull()
      .default('own'),
    bankId: text('bank_id'),
    rev: integer('rev').notNull().default(1),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'recipe_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    check('recipe_origin_check', sql`${t.origin} IN ('own', 'bank', 'claude')`),
    check('recipe_bank_id_check', sql`${t.bankId} IS NULL OR ${t.origin} = 'bank'`),
    uniqueIndex('recipe_household_name_key')
      .on(t.householdId, t.nameKey)
      .where(sql`${t.archivedAt} IS NULL`),
    uniqueIndex('recipe_household_bank_key')
      .on(t.householdId, t.bankId)
      .where(sql`${t.archivedAt} IS NULL`),
  ],
);

/**
 * A stored week proposal (spec 033, ADR-067): the household part (`WeekDoc`: resolved days, 030
 * cells, household servings, approvals), one row per household and Monday. Untrusted jsonb read
 * through `loadWeekDoc`; writes are compare-and-swap on `rev`. Household scope, via `sdb.shared`.
 */
export const weekPlan = pgTable(
  'week_plan',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    start: date('start', { mode: 'string' }).notNull(),
    doc: jsonb('doc').$type<unknown>().notNull(),
    rev: integer('rev').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'week_plan_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    unique('week_plan_household_start_key').on(t.householdId, t.start),
    check('week_plan_rev_check', sql`${t.rev} >= 0`),
    check('week_plan_doc_check', sql`jsonb_typeof(${t.doc}) = 'object'`),
  ],
);

/**
 * One member's private part of a stored week (`PersonWeekDoc`: personal meals, private servings,
 * `ruleShort`; spec 033). Person scope (`self`): the owner reads it through `sdb.own`; only the
 * trusted `sdb.weekPlanning` writes every member's rows of a generated week.
 */
export const weekPlanPerson = pgTable(
  'week_plan_person',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    weekPlanId: uuid('week_plan_id').notNull(),
    doc: jsonb('doc').$type<unknown>().notNull(),
    rev: integer('rev').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'week_plan_person_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'week_plan_person_week_plan_id_fkey',
      columns: [t.weekPlanId],
      foreignColumns: [weekPlan.id],
    }).onDelete('cascade'),
    unique('week_plan_person_week_person_key').on(t.weekPlanId, t.personId),
    check('week_plan_person_rev_check', sql`${t.rev} >= 0`),
    check('week_plan_person_doc_check', sql`jsonb_typeof(${t.doc}) = 'object'`),
  ],
);

/**
 * One dated body measurement per person per day (spec 025b1). Fixed point: grams, tenths of a
 * percent, millimetres; the CHECKs mirror 025b's `ESTIMATE_BOUNDS` (weight step 0.1 kg, waist step
 * 0.5 cm). History is kept until the person deletes an entry. Person scope (`self`).
 */
export const bodyMeasurement = pgTable(
  'body_measurement',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    measuredOn: date('measured_on', { mode: 'string' }).notNull(),
    weightG: integer('weight_g'),
    bodyFatPermille: smallint('body_fat_permille'),
    waistMm: smallint('waist_mm'),
    source: text('source', { enum: ['app', 'claude'] }).notNull(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'body_measurement_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    unique('body_measurement_person_day_key').on(t.personId, t.measuredOn),
    check(
      'body_measurement_weight_check',
      sql`${t.weightG} BETWEEN 30000 AND 250000 AND ${t.weightG} % 100 = 0`,
    ),
    check('body_measurement_body_fat_check', sql`${t.bodyFatPermille} BETWEEN 30 AND 600`),
    check(
      'body_measurement_waist_check',
      sql`${t.waistMm} BETWEEN 400 AND 2000 AND ${t.waistMm} % 5 = 0`,
    ),
    check('body_measurement_source_check', sql`${t.source} IN ('app', 'claude')`),
    check(
      'body_measurement_value_check',
      sql`num_nonnulls(${t.weightG}, ${t.bodyFatPermille}, ${t.waistMm}) >= 1`,
    ),
  ],
);

/**
 * The person's inputs for estimated targets (spec 025b1, 025b AC2), 0..1 per person. `training_day`
 * holds 025b's `TrainingSession[]`; `review` the `ReviewSnapshot` the person confirmed (app only).
 * `goal`/`sport_context` are the stated goal (ADR-038 Q1), never an equation input. Age bounds
 * depend on today, so the CHECK on `birth_year` is only a plausibility net; the domain validates.
 */
export const estimateProfile = pgTable(
  'estimate_profile',
  {
    id: id(),
    personId: uuid('person_id').notNull().unique('estimate_profile_person_id_key'),
    sex: text('sex', { enum: ['female', 'male'] }).notNull(),
    birthYear: smallint('birth_year').notNull(),
    heightMm: smallint('height_mm').notNull(),
    dailyActivity: text('daily_activity', { enum: ['seated', 'mixed', 'onFeet'] }).notNull(),
    trainingDaysPerWeek: smallint('training_days_per_week').notNull(),
    trainingDay: jsonb('training_day')
      .$type<unknown>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    review: jsonb('review').$type<unknown>(),
    goal: text('goal', {
      enum: ['muscleGain', 'recomposition', 'performance', 'maintenance'],
    }),
    sportContext: text('sport_context'),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'estimate_profile_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    check('estimate_profile_sex_check', sql`${t.sex} IN ('female', 'male')`),
    check('estimate_profile_birth_year_check', sql`${t.birthYear} BETWEEN 1900 AND 2100`),
    check(
      'estimate_profile_height_check',
      sql`${t.heightMm} BETWEEN 1200 AND 2300 AND ${t.heightMm} % 5 = 0`,
    ),
    check(
      'estimate_profile_daily_activity_check',
      sql`${t.dailyActivity} IN ('seated', 'mixed', 'onFeet')`,
    ),
    check('estimate_profile_training_days_check', sql`${t.trainingDaysPerWeek} BETWEEN 0 AND 7`),
    // CASE, not AND: jsonb_array_length raises on a non-array, so it must only see arrays.
    check(
      'estimate_profile_training_day_check',
      sql`CASE WHEN jsonb_typeof(${t.trainingDay}) = 'array' THEN jsonb_array_length(${t.trainingDay}) <= 3 AND (${t.trainingDaysPerWeek} = 0) = (jsonb_array_length(${t.trainingDay}) = 0) ELSE false END`,
    ),
    check('estimate_profile_review_check', sql`jsonb_typeof(${t.review}) = 'object'`),
    check(
      'estimate_profile_goal_check',
      sql`${t.goal} IN ('muscleGain', 'recomposition', 'performance', 'maintenance')`,
    ),
    check(
      'estimate_profile_sport_context_check',
      sql`char_length(${t.sportContext}) BETWEEN 1 AND 60`,
    ),
  ],
);

/**
 * One person's plan-fit document (spec 025d, ADR-099): the lazy observation timeline and the
 * mute preferences (`PlanFitDoc`), 0..1 per person. `self` only: never read for the other member.
 * The document is untrusted until `validatePlanFitDoc` accepts it; `rev` is the CAS counter (029b).
 */
export const planFit = pgTable(
  'plan_fit',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    doc: jsonb('doc').$type<unknown>().notNull(),
    rev: integer('rev').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'plan_fit_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    unique('plan_fit_person_id_key').on(t.personId),
    check('plan_fit_rev_check', sql`${t.rev} >= 0`),
    check('plan_fit_doc_check', sql`jsonb_typeof(${t.doc}) = 'object'`),
  ],
);

/**
 * One person's food preferences (spec 028, ADR-110): allergies, intolerances, excluded foods, the
 * weekly `smallOk` cap, soft avoids, personal slots, taste ratings and onboarding progress
 * (`FoodPrefs`), 0..1 per person. `self` only: never read for the other member. Untrusted until
 * `loadFoodPrefs` accepts it; `rev` is the CAS counter (029b). No row means the defaults.
 */
export const foodPrefs = pgTable(
  'food_prefs',
  {
    id: id(),
    personId: uuid('person_id').notNull(),
    doc: jsonb('doc').$type<unknown>().notNull(),
    rev: integer('rev').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'food_prefs_person_id_fkey',
      columns: [t.personId],
      foreignColumns: [person.id],
    }).onDelete('cascade'),
    unique('food_prefs_person_id_key').on(t.personId),
    check('food_prefs_rev_check', sql`${t.rev} >= 0`),
    check('food_prefs_doc_check', sql`jsonb_typeof(${t.doc}) = 'object'`),
  ],
);

/**
 * 060b: a shop the household names itself (no seeded names). Household logistics only. `name_key`
 * is the normalised name that makes a name unique per household. Archiving keeps products and prices.
 */
export const store = pgTable(
  'store',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'store_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    unique('store_household_name_key').on(t.householdId, t.nameKey),
    unique('store_id_household_key').on(t.id, t.householdId),
    check('store_name_check', sql`char_length(${t.name}) BETWEEN 1 AND 40`),
    check('store_name_key_check', sql`char_length(${t.nameKey}) >= 1`),
  ],
);

/**
 * 060b: a product as one store sells it (catalog key, unit, pack size, sold loose or not). The
 * composite FK to `store` makes a cross-household link impossible.
 */
export const storeProduct = pgTable(
  'store_product',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    storeId: uuid('store_id').notNull(),
    itemKey: text('item_key').notNull(),
    unit: text('unit').notNull(),
    packSize: real('pack_size').notNull(),
    loose: boolean('loose').notNull().default(false),
    label: text('label'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'store_product_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'store_product_store_fkey',
      columns: [t.storeId, t.householdId],
      foreignColumns: [store.id, store.householdId],
    }).onDelete('cascade'),
    unique('store_product_variant_key').on(t.storeId, t.itemKey, t.unit, t.packSize, t.loose),
    unique('store_product_id_household_key').on(t.id, t.householdId),
    check('store_product_item_key_check', sql`${t.itemKey} ~ '^(food|name):'`),
    check('store_product_unit_check', sql`${t.unit} IN ('g', 'ml', 'unit')`),
    check('store_product_pack_size_check', sql`${t.packSize} > 0`),
    check('store_product_label_check', sql`char_length(${t.label}) <= 80`),
  ],
);

/**
 * 060b: a dated price of one store product, in integer euro cents. Facts only: no person column,
 * who entered it is not stored. `promo_until` and `promo_min_packs` are both set or both null.
 */
export const pricePoint = pgTable(
  'price_point',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    storeProductId: uuid('store_product_id').notNull(),
    priceCents: integer('price_cents').notNull(),
    observedOn: date('observed_on', { mode: 'string' }).notNull(),
    source: text('source').notNull(),
    confidence: text('confidence').notNull(),
    promoUntil: date('promo_until', { mode: 'string' }),
    promoMinPacks: smallint('promo_min_packs'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'price_point_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'price_point_store_product_fkey',
      columns: [t.storeProductId, t.householdId],
      foreignColumns: [storeProduct.id, storeProduct.householdId],
    }).onDelete('cascade'),
    check('price_point_price_check', sql`${t.priceCents} BETWEEN 1 AND 100000`),
    check('price_point_source_check', sql`${t.source} IN ('manual', 'receipt', 'claude', 'web')`),
    check('price_point_confidence_check', sql`${t.confidence} IN ('high', 'medium', 'low')`),
    check(
      'price_point_promo_check',
      sql`(${t.promoUntil} IS NULL) = (${t.promoMinPacks} IS NULL) AND (${t.promoUntil} IS NULL OR ${t.promoUntil} >= ${t.observedOn}) AND (${t.promoMinPacks} IS NULL OR ${t.promoMinPacks} BETWEEN 1 AND 10)`,
    ),
    index('price_point_product_observed_idx').on(t.storeProductId, t.observedOn.desc()),
  ],
);

/**
 * Deploy guard (spec 010a, `system` scope): which Vercel environment owns this database host. The
 * primary key ties one host hash to exactly one environment. Stores no plaintext host and no person
 * or household data; written only by `scripts/db-migrate.ts`.
 */
/**
 * 041c: the household's own products and its usage and recurring fields per item key. Household
 * logistics only (no `person_id`, no diet data). `name` and `aisle` are set only for custom
 * `name:` products; a row with neither is just usage/recurring for a food or reference key.
 */
export const householdProduct = pgTable(
  'household_product',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    itemKey: text('item_key').notNull(),
    name: text('name'),
    aisle: text('aisle'),
    freq: real('freq').notNull().default(0),
    lastWeek: date('last_week', { mode: 'string' }),
    everyWeeks: smallint('every_weeks'),
    recurringQty: real('recurring_qty'),
    recurringFrom: date('recurring_from', { mode: 'string' }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'household_product_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    unique('household_product_household_key').on(t.householdId, t.itemKey),
    check('household_product_item_key_check', sql`${t.itemKey} ~ '^(food|name):'`),
    check(
      'household_product_custom_check',
      sql`(${t.name} IS NULL) = (${t.aisle} IS NULL) AND (${t.name} IS NULL OR ${t.itemKey} LIKE 'name:%')`,
    ),
    check('household_product_freq_check', sql`${t.freq} >= 0`),
    check(
      'household_product_recurring_check',
      sql`(${t.everyWeeks} IS NULL) = (${t.recurringQty} IS NULL) AND (${t.everyWeeks} IS NULL) = (${t.recurringFrom} IS NULL)`,
    ),
    check('household_product_every_weeks_check', sql`${t.everyWeeks} IN (1, 2, 4)`),
    check('household_product_recurring_qty_check', sql`${t.recurringQty} > 0`),
  ],
);

/**
 * 042b: the household's shopping list of one week (shared logistics, no person column). `rev` is the
 * compare-and-swap counter of generation (042c); `source_stamp` is a server-side hash of the week's
 * sources, never read by a client.
 */
export const shoppingList = pgTable(
  'shopping_list',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    start: date('start', { mode: 'string' }).notNull(),
    rev: integer('rev').notNull().default(0),
    sourceStamp: text('source_stamp').notNull().default(''),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'shopping_list_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    unique('shopping_list_household_start_key').on(t.householdId, t.start),
    unique('shopping_list_id_household_key').on(t.id, t.householdId),
    check('shopping_list_rev_check', sql`${t.rev} >= 0`),
  ],
);

/**
 * 042b: one line of the shared list. `list_id` null is a manual item (shown in both weeks). The
 * `checked`, `at_home` and `removed` flags are last-write-wins registers with the client time (epoch
 * ms, 0 = never written) of the write that set them (ADR-091). `qty` is the rounded buy, never need.
 */
export const shoppingItem = pgTable(
  'shopping_item',
  {
    id: id(),
    householdId: uuid('household_id').notNull(),
    listId: uuid('list_id'),
    itemKey: text('item_key').notNull(),
    name: text('name').notNull(),
    aisle: text('aisle').notNull(),
    unit: text('unit').notNull(),
    qty: real('qty'),
    packs: jsonb('packs')
      .$type<unknown>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    cooked: boolean('cooked').notNull().default(false),
    toCheck: boolean('to_check').notNull().default(false),
    fromMeal: boolean('from_meal').notNull().default(false),
    fromRecurring: boolean('from_recurring').notNull().default(false),
    uses: text('uses')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    checked: boolean('checked').notNull().default(false),
    checkedAt: doublePrecision('checked_at').notNull().default(0),
    atHome: boolean('at_home').notNull().default(false),
    atHomeAt: doublePrecision('at_home_at').notNull().default(0),
    removed: boolean('removed').notNull().default(false),
    removedAt: doublePrecision('removed_at').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'shopping_item_household_id_fkey',
      columns: [t.householdId],
      foreignColumns: [household.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'shopping_item_list_fkey',
      columns: [t.listId, t.householdId],
      foreignColumns: [shoppingList.id, shoppingList.householdId],
    }).onDelete('cascade'),
    check('shopping_item_item_key_check', sql`${t.itemKey} ~ '^(food|name):'`),
    check('shopping_item_qty_check', sql`${t.qty} > 0`),
    check(
      'shopping_item_origin_check',
      sql`(${t.listId} IS NULL) = (NOT ${t.fromMeal} AND NOT ${t.fromRecurring}) AND (${t.listId} IS NOT NULL OR ${t.qty} IS NULL)`,
    ),
    check(
      'shopping_item_uses_check',
      sql`cardinality(${t.uses}) <= 50 AND (cardinality(${t.uses}) = 0 OR ${t.fromMeal})`,
    ),
    check(
      'shopping_item_register_check',
      sql`${t.checkedAt} >= 0 AND ${t.atHomeAt} >= 0 AND ${t.removedAt} >= 0`,
    ),
    uniqueIndex('shopping_item_list_key_unit_idx')
      .on(t.listId, t.itemKey, t.unit)
      .where(sql`${t.listId} IS NOT NULL`),
  ],
);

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

// Better Auth tables (spec 011; OAuth and JWKS tables from 013), generated into auth-schema.ts by `pnpm auth:schema`. Only the
// tables are re-exported; relations stay in auth-schema.ts.
export {
  auth_account,
  auth_jwks,
  auth_rate_limit,
  auth_session,
  auth_user,
  auth_verification,
  oauth_access_token,
  oauth_client,
  oauth_client_assertion,
  oauth_client_resource,
  oauth_consent,
  oauth_refresh_token,
  oauth_resource,
} from './auth-schema.ts';
