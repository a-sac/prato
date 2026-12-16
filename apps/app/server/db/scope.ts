import type { DietCategory, Facet, FacetMap } from '@prato/domain';
import type { InferSelectModel, SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type * as schema from './schema.ts';
import type { Ops } from './scoped.ts';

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
  household_product: 'household',
  shopping_list: 'household',
  shopping_item: 'household',
  store: 'household',
  store_product: 'household',
  price_point: 'household',
  nutrition_profile: 'person',
  household_context: 'household',
  person_context: 'person',
  plan_rules_version: 'person',
  supplement: 'person',
  supplement_log: 'person',
  week_plan: 'household',
  week_plan_person: 'person',
  body_measurement: 'person',
  estimate_profile: 'person',
  plan_fit: 'person',
  food_prefs: 'person',
  deploy_target: 'system',
  auth_user: 'system',
  auth_session: 'user',
  auth_account: 'user',
  auth_verification: 'system',
  auth_rate_limit: 'system',
  auth_jwks: 'system',
  oauth_client: 'system',
  oauth_resource: 'system',
  oauth_client_resource: 'system',
  oauth_client_assertion: 'system',
  oauth_access_token: 'system',
  oauth_consent: 'user',
  oauth_refresh_token: 'user',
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

type PeerCols<T extends PgTable> = T['_']['columns'];
type PeerColName<T extends PgTable> = keyof PeerCols<T> & string;

/**
 * A declared measurement series of a person table (012d). `peer.trend` reads only declared series:
 * `date` must be a `date` column (string mode) not tagged `self`, `value` a numeric column tagged
 * exactly `measurements` (ADR-062). `by` lists the only columns a trend may filter on, by equality:
 * coarse discriminators tagged `household` or `measurementsTrend` (for example a metric kind);
 * never the date or value column.
 */
export interface PeerSeries<T extends PgTable> {
  readonly date: PeerColName<T>;
  readonly value: PeerColName<T>;
  readonly by?: readonly PeerColName<T>[];
}

/**
 * A person table the other member may read (012d). `facets` classifies every column
 * (typecheck-forced); `peer.select` returns rows already projected with it. `rows` is a mandatory
 * row predicate (for example "no drafts") ANDed into every peer read of the table.
 */
export interface PeerEntry<T extends PgTable> {
  readonly category: DietCategory | readonly DietCategory[];
  readonly facets: FacetMap<InferSelectModel<T>>;
  rows?(cols: PeerCols<T>, ops: Ops): SQL | undefined;
  readonly series?: Readonly<Record<string, PeerSeries<T>>>;
}

/** `'self'` (never readable by the other member) or a full peer entry. */
export type PeerSpec<T extends PgTable> = 'self' | PeerEntry<T>;

/** Any table's `PeerSpec`, as the scoping registry holds them (checked per table where declared). */
export type AnyPeerSpec =
  | 'self'
  | {
      readonly category: DietCategory | readonly DietCategory[];
      readonly facets: Readonly<Record<string, Facet | 'household'>>;
      rows?(cols: never, ops: Ops): SQL | undefined;
      readonly series?: Readonly<
        Record<
          string,
          { readonly date: string; readonly value: string; readonly by?: readonly string[] }
        >
      >;
    };

type SchemaTable<N extends string> = Extract<
  (typeof schema)[keyof typeof schema],
  PgTable & { _: { name: N } }
>;

/**
 * Every person table, classified. A new person table fails typecheck until it is listed here.
 * When in doubt, `'self'` (ADR-033).
 */
export const PEER_CATEGORY = {
  nutrition_profile: 'self', // fixed by spec 012b
  person_context: 'self', // 029 private modes (sick, freeMeal), ADR-016
  // 022: `content` mixes plan structure (`plan`) and targets (`goals`) in one jsonb column, which a
  // column facet cannot split; drafts are work in progress. Opened only by a spec that adds a
  // projection (ADR-033), so private for now (fail closed).
  plan_rules_version: 'self',
  // 025f: supplements are diet data under the `supplements` switch (ADR-033), but no route reads
  // them for the other member yet, so they stay private (fail closed) until a spec adds a peer view.
  supplement: 'self',
  supplement_log: 'self',
  // 033 (ADR-067): personal meals, private servings and `ruleShort` of one member's week. The other
  // member never reads them (Semana shows only their projected 030 cells, from `week_plan`).
  week_plan_person: 'self',
  // 025b1: measurements are `measurements` data and the profile mixes `measurements` (sex, birth
  // year, height), `training` and `goals` (ADR-033), but no route reads them for the other member
  // yet, so both stay private (fail closed) until 025b2 adds a peer view with its facet map.
  body_measurement: 'self',
  estimate_profile: 'self',
  // 025d (ADR-099): the plan-fit timeline and summary are measurement-grade (the protein range gives
  // the weight back). The other member sees at most `projectPlanFitForPeer`, never this row.
  plan_fit: 'self',
  // 028 (ADR-110): allergies, intolerances, exclusions, taste and onboarding progress. No sharing
  // switch; the other member sees only the effect on shared meals (ADR-042 residual).
  food_prefs: 'self',
} as const satisfies { readonly [N in PersonTableName]: PeerSpec<SchemaTable<N>> };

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
  'auth_jwks', // signing keys for MCP access tokens; private key encrypted with BETTER_AUTH_SECRET
  'oauth_client', // OAuth clients (CIMD/DCR); user_id is unused: Prato never registers user-owned clients
  'oauth_resource', // the one protected resource (`<baseURL>/mcp`) and its token policy
  'oauth_client_resource', // client ↔ resource links
  'oauth_client_assertion', // private_key_jwt replay ids; unused (public clients only)
  'oauth_access_token', // opaque access tokens; unused, MCP tokens are resource-bound JWTs
];

/**
 * `system` tables that still carry a nullable `user_id` from Better Auth's schema, each with a
 * reason. Prato writes no user-owned rows to them (013).
 */
export const SYSTEM_TABLES_WITH_OPTIONAL_USER: readonly TableName[] = [
  'oauth_client', // owner of a session-registered client; registration here is unauthenticated
  'oauth_access_token', // opaque tokens are never issued: every MCP token is a JWT
];
