/**
 * The scoping capability (spec 012, ADR-051). Route and MCP code never hold `Db`: they get a
 * `ScopedDb` bound to a `Scope` minted here from the authenticated user. Person-private tables are
 * filtered and forced on `person_id`, household-shared tables on `household_id`, and `household` /
 * `person` are reachable only through fixed projections. Tables are addressed by registry name.
 */
import {
  and,
  asc,
  Column,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  type InferInsertModel,
  type InferSelectModel,
  is,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  not,
  or,
  Param,
  SQL,
  sql,
  StringChunk,
} from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import {
  can,
  DIET_CATEGORIES,
  type DietCategory,
  type Facet,
  type FacetMap,
  type LeftoverPref,
  localIsoDate,
  parseLeftoverPref,
  parsePortionPref,
  parseSharingPatch,
  type PortionPref,
  projectForViewer,
  type SharingPrefs,
  toLeftoverPref,
  toMeasurementLevel,
  toPortionPref,
  type Trend,
  trendOf,
  visibleFacets,
  weekStart,
} from '@prato/domain';
import { type Clock, inviteOps, type InviteOps } from './invites.ts';
import { parseHouseholdName } from './onboarding.ts';
import { type ShoppingStore, shoppingOps } from './shopping.ts';
import { type WeekPlanning, weekPlanningOps } from './weeks.ts';
import {
  bodyMeasurement,
  estimateProfile,
  foodPrefs,
  household,
  householdContext,
  householdProduct,
  nutritionProfile,
  person,
  personContext,
  planFit,
  planRulesVersion,
  pricePoint,
  recipe,
  shoppingItem,
  shoppingList,
  store,
  storeProduct,
  supplement,
  supplementLog,
  weekPlan,
  weekPlanPerson,
} from './schema.ts';
import {
  PEER_CATEGORY,
  type AnyPeerSpec,
  type PersonTableName,
  type SharedTableName,
} from './scope.ts';
import type { Db } from './types.ts';

export type Role = 'owner' | 'partner';

declare const scopeBrand: unique symbol;
/** Minted only by `resolveScope` (and the test minter); a plain object is not a `Scope`. */
export type Scope = Readonly<{ personId: string; householdId: string; role: Role }> & {
  readonly [scopeBrand]: true;
};

function mintScope(row: { personId: string; householdId: string; role: Role }): Scope {
  return Object.freeze({
    personId: row.personId,
    householdId: row.householdId,
    role: row.role,
  }) as Scope;
}

/** The caller's scope from `person.user_id`, or null when the user has no household yet. */
export async function resolveScope(db: Db, userId: string): Promise<Scope | null> {
  const [row] = await db
    .select({ personId: person.id, householdId: person.householdId, role: person.role })
    .from(person)
    .where(eq(person.userId, userId))
    .limit(1);
  return row ? mintScope(row) : null;
}

export type ScopeViolationCode = 'scope_key' | 'unknown_table' | 'invalid_query';

/** Thrown before any SQL. The message holds only the code and the table name. */
export class ScopeViolation extends Error {
  override readonly name = 'ScopeViolation';
  constructor(
    readonly code: ScopeViolationCode,
    readonly table: string,
  ) {
    super(`${code}:${table}`);
  }
}

/** Keys that the scoping layer owns; caller-provided values carrying them are rejected. */
export const SCOPE_KEYS = ['id', 'personId', 'person_id', 'householdId', 'household_id'] as const;
type ScopeKey = (typeof SCOPE_KEYS)[number];

/** The only operators a `where` callback receives. */
export const OPS = Object.freeze({
  eq,
  ne,
  gt,
  gte,
  lt,
  lte,
  and,
  or,
  not,
  inArray,
  isNull,
  isNotNull,
  like,
});
export type Ops = typeof OPS;

export interface Registry {
  person: Readonly<Record<string, PgTable>>;
  shared: Readonly<Record<string, PgTable>>;
  /** Peer spec per person table (012d); a table missing here is `'self'` (fail closed). */
  peer: Readonly<Record<string, AnyPeerSpec>>;
}

/** Requires one table per name, so a newly classified table without an entry fails typecheck. */
type TablesNamed<N extends string> = Readonly<Record<N, PgTable>> &
  Readonly<Record<string, PgTable>>;

/** Production tables by name; `scope.test.ts` asserts the keys equal PERSON/SHARED_TABLES. */
export const PROD_REGISTRY = {
  person: {
    nutrition_profile: nutritionProfile,
    person_context: personContext,
    plan_rules_version: planRulesVersion,
    supplement,
    supplement_log: supplementLog,
    week_plan_person: weekPlanPerson,
    body_measurement: bodyMeasurement,
    estimate_profile: estimateProfile,
    plan_fit: planFit,
    food_prefs: foodPrefs,
  },
  shared: {
    recipe,
    household_context: householdContext,
    week_plan: weekPlan,
    household_product: householdProduct,
    shopping_list: shoppingList,
    shopping_item: shoppingItem,
    store,
    store_product: storeProduct,
    price_point: pricePoint,
  },
  peer: PEER_CATEGORY,
} as const satisfies {
  person: TablesNamed<PersonTableName>;
  shared: TablesNamed<SharedTableName>;
  peer: Readonly<Record<PersonTableName, AnyPeerSpec>>;
};

type Cols<T extends PgTable> = T['_']['columns'];
export type Row<T extends PgTable> = InferSelectModel<T>;
export type InsertValues<T extends PgTable> = Omit<InferInsertModel<T>, ScopeKey>;
export type UpdateSet<T extends PgTable> = Partial<InsertValues<T>>;
export type Where<T extends PgTable> = (cols: Cols<T>, ops: Ops) => SQL | undefined;
export interface OrderBy<T extends PgTable> {
  column: keyof Cols<T> & string;
  dir?: 'asc' | 'desc';
}
export interface SelectOptions<T extends PgTable> {
  where?: Where<T>;
  orderBy?: readonly OrderBy<T>[];
  limit?: number;
}

export interface TableAccess<Tables extends Readonly<Record<string, PgTable>>> {
  select<N extends keyof Tables & string>(
    name: N,
    opts?: SelectOptions<Tables[N]>,
  ): Promise<Row<Tables[N]>[]>;
  /** Rows of the scope matching `where`; reads no columns beyond the count. */
  count<N extends keyof Tables & string>(name: N, where?: Where<Tables[N]>): Promise<number>;
  insert<N extends keyof Tables & string>(
    name: N,
    values: InsertValues<Tables[N]> | readonly InsertValues<Tables[N]>[],
  ): Promise<Row<Tables[N]>[]>;
  update<N extends keyof Tables & string>(
    name: N,
    set: UpdateSet<Tables[N]>,
    where: Where<Tables[N]>,
  ): Promise<Row<Tables[N]>[]>;
  delete<N extends keyof Tables & string>(
    name: N,
    where: Where<Tables[N]>,
  ): Promise<Row<Tables[N]>[]>;
}

/** Default and maximum `limit` of a peer read (012d). */
export const PEER_DEFAULT_LIMIT = 100;
export const PEER_MAX_LIMIT = 500;

/**
 * A peer read: `{ shared: false }` is the whole answer when the category is off (012d). Rows are
 * already projected with the table's `FacetMap` under the subject's prefs as read by the same
 * statement; `visible` is that facet set, for projecting anything derived from the rows.
 */
export type PeerRows<T extends PgTable> =
  | { shared: false }
  | { shared: true; subjectId: string; visible: readonly Facet[]; rows: Partial<Row<T>>[] };
export type PeerTrend =
  { shared: false } | { shared: true; subjectId: string; trend: Trend | null };

/**
 * A trend picks a series declared in the table's peer entry. `filter` matches the series' `by`
 * columns by equality; nothing else (no `where`, no date or value predicate) is accepted.
 */
export interface PeerTrendOptions {
  series: string;
  filter?: Readonly<Record<string, string | number | boolean>>;
}

/**
 * Read-only access to the other member's person rows (spec 012b "Decided for 012d"). The subject
 * is always the scope's other member: no method takes a person id. Each call is one statement
 * gated by the subject's sharing switch at that instant; nothing is cached.
 */
export interface PeerAccess<Tables extends Readonly<Record<string, PgTable>>> {
  /**
   * The subject's rows, projected, when they share the table's category (`measurements` only at
   * `full`). A `where` or `orderBy` column also requires its own facet to be shared; a `self` or
   * unmapped column throws `invalid_query`. `limit` defaults to 100, at most 500.
   */
  select<N extends keyof Tables & string>(
    name: N,
    opts?: SelectOptions<Tables[N]>,
  ): Promise<PeerRows<Tables[N]>>;
  /**
   * The subject's `Trend` of a declared series at level `trend` or `full`. Values stay in the
   * trusted zone; only direction and week Mondays leave it.
   */
  trend(name: keyof Tables & string, opts: PeerTrendOptions): Promise<PeerTrend>;
}

export interface Member {
  id: string;
  displayName: string;
  role: Role;
  isSelf: boolean;
  /** The member's own sharing prefs (spec 012b): what the other member may see about them. */
  sharing: SharingPrefs;
}

/** The `person` sharing columns (spec 012b), the only ones `members()` adds and `setSharing` writes. */
const SHARING_FIELDS = {
  sharePersonalMeals: person.sharePersonalMeals,
  sharePortions: person.sharePortions,
  sharePlan: person.sharePlan,
  shareGoals: person.shareGoals,
  shareLogs: person.shareLogs,
  shareSupplements: person.shareSupplements,
  shareTraining: person.shareTraining,
  shareMeasurements: person.shareMeasurements,
} as const;

/** Sharing pref → its `person` field. */
const SHARING_FIELD_OF = {
  personalMeals: 'sharePersonalMeals',
  portions: 'sharePortions',
  plan: 'sharePlan',
  goals: 'shareGoals',
  logs: 'shareLogs',
  supplements: 'shareSupplements',
  training: 'shareTraining',
  measurements: 'shareMeasurements',
} as const satisfies Record<keyof SharingPrefs, keyof typeof SHARING_FIELDS>;

/** The `person` sharing columns as read from the database. */
export type SharingRow = Pick<InferSelectModel<typeof person>, keyof typeof SHARING_FIELDS>;

/** Prefs from a `person` row; an unknown measurement level reads as `'off'` (fail closed). */
export function sharingFromRow(row: SharingRow): SharingPrefs {
  return {
    personalMeals: row.sharePersonalMeals,
    portions: row.sharePortions,
    plan: row.sharePlan,
    goals: row.shareGoals,
    logs: row.shareLogs,
    supplements: row.shareSupplements,
    training: row.shareTraining,
    measurements: toMeasurementLevel(row.shareMeasurements),
  };
}

export type RenameHouseholdResult =
  | { ok: true; value: { id: string; name: string | null } }
  | { ok: false; code: 'FORBIDDEN_ROLE' | 'INVALID_HOUSEHOLD_NAME' };

export interface ScopedDb<R extends Registry = typeof PROD_REGISTRY> {
  readonly scope: Scope;
  readonly own: TableAccess<R['person']>;
  readonly shared: TableAccess<R['shared']>;
  /** The only read path to the other member's person rows (012d); read-only. */
  readonly peer: PeerAccess<R['person']>;
  /** `{ id, name }` of the scope's household. */
  household(): Promise<{ id: string; name: string | null }>;
  /** The scope's household members, owner first. Never `userId`, email or timestamps. */
  members(): Promise<Member[]>;
  /**
   * Updates the caller's own sharing prefs (only the given columns and `updated_at`) and returns
   * the full prefs after the write. Re-validated here; an invalid patch throws before any SQL.
   */
  setSharing(patch: Partial<SharingPrefs>): Promise<SharingPrefs>;
  /** The caller's own usual portion (031b), read through `toPortionPref` (fail closed). */
  portionPref(): Promise<PortionPref>;
  /**
   * Updates only the caller's `portion_scale` (and `updated_at`). Re-validated here; an invalid pref
   * throws before any SQL.
   */
  setPortionPref(pref: PortionPref): Promise<PortionPref>;
  /** The caller's own "eats reheated leftovers" preference (032b), read through `toLeftoverPref`. */
  leftoverPref(): Promise<LeftoverPref>;
  /** Updates only the caller's `eats_leftovers`. Re-validated here; invalid throws before any SQL. */
  setLeftoverPref(pref: LeftoverPref): Promise<LeftoverPref>;
  /** Renames the scope's household. Owner only, checked here before any SQL. */
  renameHousehold(name: string | null): Promise<RenameHouseholdResult>;
  /** Household invites (012a), owner-gated by `can(role, 'invite')`; never via `shared`. */
  readonly invites: InviteOps;
  /**
   * The trusted planner capability (033b, ADR-067): every member's planning constraints and the
   * write of a generated week. Server-only; never on `McpScopedDb`.
   */
  readonly weekPlanning: WeekPlanning;
  /** The household's shopping list (042b): rows of this household only, no person data. */
  readonly shopping: ShoppingStore;
  /** Runs `fn` with a `ScopedDb` of the same scope on one transaction. */
  transaction<T>(fn: (sdb: ScopedDb<R>) => Promise<T>): Promise<T>;
}

/**
 * A registry table by name with its scope column (`person_id` or `household_id`), or
 * `unknown_table`; `column(c)` is an own column or `invalid_query`. Shared by `own`, `shared` and
 * `peer`.
 */
function resolveTable(
  tables: Readonly<Record<string, PgTable>>,
  name: string,
  key: 'personId' | 'householdId',
) {
  if (!Object.hasOwn(tables, name)) throw new ScopeViolation('unknown_table', name);
  const table = tables[name];
  if (!table) throw new ScopeViolation('unknown_table', name);
  const cols: Record<string, PgColumn> = getTableColumns(table);
  const scopeCol = cols[key];
  if (scopeCol?.name !== (key === 'personId' ? 'person_id' : 'household_id')) {
    throw new ScopeViolation('unknown_table', name);
  }
  const column = (c: string): PgColumn => {
    const col = Object.hasOwn(cols, c) ? cols[c] : undefined;
    if (!col) throw new ScopeViolation('invalid_query', name);
    return col;
  };
  return { table, cols, scopeCol, column };
}

function access<Tables extends Readonly<Record<string, PgTable>>>(
  db: Db,
  tables: Tables,
  key: 'personId' | 'householdId',
  value: string,
): TableAccess<Tables> {
  function resolve(name: string) {
    const { table, cols, scopeCol, column } = resolveTable(tables, name, key);
    const tableCols = new Set<unknown>(Object.values(cols));
    const filter = (where: ((c: never, o: Ops) => SQL | undefined) | undefined): SQL => {
      const own = eq(scopeCol, value);
      const extra = where?.(Object.freeze({ ...cols }) as never, OPS);
      if (extra === undefined) return own;
      // The same fail-closed walk as `peer.select`: only `OPS` text, plain bound values and this
      // table's columns, so a forged chunk or a foreign column cannot widen the scope (ADR-051).
      const seen = new Set<unknown>();
      columnsIn(extra, seen, name);
      for (const col of seen) {
        if (!tableCols.has(col)) throw new ScopeViolation('invalid_query', name);
      }
      return and(own, extra) ?? own;
    };
    return { table, cols, column, filter };
  }

  function checkValues(name: string, v: unknown): Record<string, unknown> {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new ScopeViolation('invalid_query', name);
    }
    for (const k of SCOPE_KEYS) if (k in v) throw new ScopeViolation('scope_key', name);
    return v as Record<string, unknown>;
  }

  // Drizzle's builders are typed per concrete table; the generic contract is enforced by the
  // public `TableAccess` signature, so results are narrowed once here.
  return {
    async select(name, opts = {}) {
      const { table, column, filter } = resolve(name);
      const order = (opts.orderBy ?? []).map(({ column: c, dir }) =>
        dir === 'desc' ? desc(column(c)) : asc(column(c)),
      );
      const { limit } = opts;
      if (limit !== undefined && !(Number.isSafeInteger(limit) && limit >= 0)) {
        throw new ScopeViolation('invalid_query', name);
      }
      const q = db
        .select()
        .from(table)
        .where(filter(opts.where))
        .orderBy(...order);
      const rows = limit === undefined ? await q : await q.limit(limit);
      return rows as Row<Tables[typeof name]>[];
    },
    async count(name, where) {
      const { table, filter } = resolve(name);
      const [row] = await db.select({ n: count() }).from(table).where(filter(where));
      return row?.n ?? 0;
    },
    async insert(name, values) {
      const { table } = resolve(name);
      const list = (Array.isArray(values) ? values : [values]) as unknown[];
      const forced = list.map((v) => ({ ...checkValues(name, v), [key]: value }));
      if (forced.length === 0) return [];
      const rows = await db.insert(table).values(forced).returning();
      return rows as Row<Tables[typeof name]>[];
    },
    async update(name, set, where) {
      const { table, filter } = resolve(name);
      const values = checkValues(name, set);
      if (Object.keys(values).length === 0) return [];
      const rows = await db
        .update(table)
        .set(values)
        .where(filter(where as never))
        .returning();
      return rows as Row<Tables[typeof name]>[];
    },
    async delete(name, where) {
      const { table, filter } = resolve(name);
      const rows = await db
        .delete(table)
        .where(filter(where as never))
        .returning();
      return rows as Row<Tables[typeof name]>[];
    },
  };
}

/** The SQL gate per diet category on the subject's `person` row: exact matches (fail closed). */
const CATEGORY_GATE = {
  plan: () => eq(person.sharePlan, true),
  goals: () => eq(person.shareGoals, true),
  logs: () => eq(person.shareLogs, true),
  supplements: () => eq(person.shareSupplements, true),
  training: () => eq(person.shareTraining, true),
  measurements: () => eq(person.shareMeasurements, 'full'),
} as const satisfies Record<DietCategory, () => SQL>;

/** The SQL gate per facet, mirroring the domain `visibleFacets` (`undefined`: always visible). */
function facetGate(tag: Facet | 'household', name: string): SQL | undefined {
  switch (tag) {
    case 'household':
      return undefined;
    case 'mealName':
      return eq(person.sharePersonalMeals, true);
    case 'portion':
      return eq(person.sharePortions, true);
    case 'measurementsTrend':
      return inArray(person.shareMeasurements, ['trend', 'full']);
    case 'self':
      return sql`false`;
    default: {
      // A tag outside the closed facet set (a malformed registry) is rejected, never ungated.
      if (!Object.hasOwn(CATEGORY_GATE, tag)) throw new ScopeViolation('invalid_query', name);
      return CATEGORY_GATE[tag]();
    }
  }
}

const NUMERIC_COLUMN_TYPES: ReadonlySet<string> = new Set([
  'PgDoublePrecision',
  'PgReal',
  'PgInteger',
  'PgSmallInt',
  'PgNumeric',
  'PgBigInt53',
]);
/**
 * Column types that may carry `measurementsTrend` (ADR-062): coarse discriminators only. That
 * facet is visible at level `trend`, so a numeric or date column tagged with it would hand out
 * raw values or days (by projection, or as a `where` / `orderBy` bisection oracle).
 */
const TREND_TAG_COLUMN_TYPES: ReadonlySet<string> = new Set([
  'PgText',
  'PgVarchar',
  'PgChar',
  'PgEnumColumn',
  'PgBoolean',
]);
/** A series value is raw data: only `measurements` (level `full`) may tag it. */
const SERIES_VALUE_FACETS: readonly (Facet | 'household')[] = ['measurements'];
/**
 * Series date tags that need no gate beyond the trend level itself (only week Mondays leave SQL).
 * Any other diet tag adds its own switch to the statement gate; `self` is `invalid_query`.
 */
const SERIES_DATE_FACETS: readonly (Facet | 'household')[] = ['household', 'measurements'];
/** `by` columns are coarse discriminators visible at level `trend` (no existence oracle). */
const SERIES_BY_FACETS: readonly (Facet | 'household')[] = ['household', 'measurementsTrend'];
const TREND_OPTION_KEYS: ReadonlySet<string> = new Set(['series', 'filter']);
/** The household's calendar zone: "today" and week boundaries are Lisbon dates (029b AC5). */
export const HOUSEHOLD_TIME_ZONE = 'Europe/Lisbon';

type AnyPeerEntry = Exclude<AnyPeerSpec, 'self'>;

/**
 * The table's peer entry and its categories, or null (`'self'`, missing, malformed, or naming a
 * category outside `DIET_CATEGORIES`): fail closed. A `measurementsTrend` tag on a column that is
 * not a coarse discriminator is a registry error (`invalid_query`).
 */
function peerEntryOf(
  peer: Readonly<Record<string, AnyPeerSpec>>,
  name: string,
  cols: Readonly<Record<string, PgColumn>>,
): { entry: AnyPeerEntry; cats: readonly DietCategory[] } | null {
  const spec: unknown = Object.hasOwn(peer, name) ? peer[name] : undefined;
  if (typeof spec !== 'object' || spec === null) return null;
  const entry = spec as AnyPeerEntry;
  const raw: unknown = entry.category;
  const list: readonly unknown[] = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : [];
  const known = DIET_CATEGORIES as readonly unknown[];
  if (list.length === 0 || !list.every((c) => known.includes(c))) return null;
  const facets: unknown = entry.facets;
  if (typeof facets !== 'object' || facets === null) return null;
  for (const [k, tag] of Object.entries(facets as Record<string, unknown>)) {
    if (tag !== 'measurementsTrend') continue;
    const col = Object.hasOwn(cols, k) ? cols[k] : undefined;
    if (!col || !TREND_TAG_COLUMN_TYPES.has(col.columnType)) {
      throw new ScopeViolation('invalid_query', name);
    }
  }
  return { entry, cats: list as readonly DietCategory[] };
}

/** A column's facet tag; an unmapped column is `self` (fail closed). */
function tagOf(facets: FacetMap<Record<string, unknown>>, key: string): Facet | 'household' {
  return Object.hasOwn(facets, key) ? (facets[key] ?? 'self') : 'self';
}

/** Every literal SQL text the `OPS` helpers emit (drizzle-orm 0.45); anything else is rejected. */
const OPS_TEXT: ReadonlySet<string> = new Set([
  '',
  ' = ',
  ' <> ',
  ' > ',
  ' >= ',
  ' < ',
  ' <= ',
  '(',
  ')',
  ' and ',
  ' or ',
  'not ',
  ' in ',
  'false',
  ' is null',
  ' is not null',
  ' like ',
]);

/**
 * Every column a `where` expression references, found by walking its SQL chunks (not by watching
 * property reads, which a cast or a property descriptor can bypass). Only `OPS` text chunks,
 * bound primitive or Date parameters, primitives and columns are accepted; tables, subqueries, views, identifiers and
 * placeholders are `invalid_query`.
 */
function columnsIn(chunk: unknown, out: Set<unknown>, name: string, depth = 0): void {
  if (depth > 256) throw new ScopeViolation('invalid_query', name);
  if (is(chunk, SQL)) {
    for (const c of chunk.queryChunks) columnsIn(c, out, name, depth + 1);
    return;
  }
  if (Array.isArray(chunk)) {
    for (const c of chunk as unknown[]) columnsIn(c, out, name, depth + 1);
    return;
  }
  if (is(chunk, Column)) {
    out.add(chunk);
    return;
  }
  // Fail closed: only the literal text the `OPS` helpers emit and plain bound values pass, so raw
  // SQL (`sql.raw`, template text, Param-wrapped SQL, forged chunks) can never smuggle a column.
  if (chunk instanceof StringChunk) {
    if (!OPS_TEXT.has(chunk.value.join(''))) throw new ScopeViolation('invalid_query', name);
    return;
  }
  if (chunk instanceof Param) {
    const v: unknown = chunk.value;
    const tv = typeof v;
    const plain =
      v === null ||
      tv === 'string' ||
      tv === 'number' ||
      tv === 'boolean' ||
      tv === 'bigint' ||
      (v instanceof Date && Object.getPrototypeOf(v) === Date.prototype);
    if (!plain) throw new ScopeViolation('invalid_query', name);
    return;
  }
  if (chunk === null || chunk === undefined) return;
  const t = typeof chunk;
  if (t === 'string' || t === 'number' || t === 'boolean' || t === 'bigint') return;
  throw new ScopeViolation('invalid_query', name);
}

function peerAccess<Tables extends Readonly<Record<string, PgTable>>>(
  db: Db,
  scope: Scope,
  tables: Tables,
  peer: Readonly<Record<string, AnyPeerSpec>>,
  clock: Clock,
): PeerAccess<Tables> {
  /**
   * The other member of the scope's household whose `person` row passes `gate`, only while the
   * household has exactly one other member (enforced in SQL, independent of any `limit`).
   */
  const subject = (gate: SQL | undefined): SQL => {
    const onlyOne = sql`(select count(*) from ${person} as peer_other where peer_other.household_id = ${scope.householdId} and peer_other.id <> ${scope.personId}) = 1`;
    return (
      and(
        eq(person.householdId, scope.householdId),
        ne(person.id, scope.personId),
        onlyOne,
        gate,
      ) ?? sql`false`
    );
  };

  /** Exactly one subject id in the result, or null (defence in depth over the SQL guard). */
  function single(rows: readonly { subjectId: string }[]): string | null {
    const ids = new Set(rows.map((r) => r.subjectId));
    const [only] = ids;
    return ids.size === 1 && only !== undefined ? only : null;
  }

  // One statement per read: the subject's `person` row (with its sharing columns) LEFT JOIN its
  // rows, so "shared, no rows" and "not shared" stay distinct and the projection uses the prefs
  // the gate saw.
  return Object.freeze({
    async select(name, opts = {}) {
      const { table, cols, scopeCol, column } = resolveTable(tables, name, 'personId');
      const used = new Set<string>();
      const order = (opts.orderBy ?? []).map(({ column: c, dir }) => {
        const col = column(c);
        used.add(c);
        return dir === 'desc' ? desc(col) : asc(col);
      });
      // No order given: by id (random), never insertion order, which would leak chronology when
      // the date facet is hidden.
      if (order.length === 0 && Object.hasOwn(cols, 'id')) order.push(asc(column('id')));
      const limit = opts.limit ?? PEER_DEFAULT_LIMIT;
      if (!(Number.isSafeInteger(limit) && limit >= 1 && limit <= PEER_MAX_LIMIT)) {
        throw new ScopeViolation('invalid_query', name);
      }
      const found = peerEntryOf(peer, name, cols);
      if (!found) return { shared: false };
      const { entry, cats } = found;
      const frozen = Object.freeze({ ...cols });
      const extra = opts.where?.(frozen, OPS);
      if (extra !== undefined) {
        const seen = new Set<unknown>();
        columnsIn(extra, seen, name);
        for (const col of seen) {
          const key = Object.keys(cols).find((k) => cols[k] === col);
          if (key === undefined) throw new ScopeViolation('invalid_query', name);
          used.add(key);
        }
      }
      const facets = entry.facets as FacetMap<Record<string, unknown>>;
      const columnGates = [...used].map((c) => {
        const tag = tagOf(facets, c);
        if (tag === 'self') throw new ScopeViolation('invalid_query', name);
        return facetGate(tag, name);
      });
      const own = eq(scopeCol, person.id);
      const on = and(own, entry.rows?.(frozen as never, OPS), extra) ?? own;
      const gate = and(or(...cats.map((c) => CATEGORY_GATE[c]())), ...columnGates);
      const rows = await db
        .select({ subjectId: person.id, prefs: SHARING_FIELDS, row: cols })
        .from(person)
        .leftJoin(table, on)
        .where(subject(gate))
        .orderBy(...order)
        .limit(limit);
      const subjectId = single(rows);
      const [first] = rows;
      if (subjectId === null || !first) return { shared: false };
      const visible = visibleFacets(scope.personId, subjectId, sharingFromRow(first.prefs));
      const projected = rows.flatMap((r) =>
        r.row ? [projectForViewer(r.row as Record<string, unknown>, facets, visible)] : [],
      );
      return {
        shared: true,
        subjectId,
        visible,
        rows: projected as Partial<Row<Tables[typeof name]>>[],
      };
    },
    async trend(name, opts) {
      const { table, cols, scopeCol, column } = resolveTable(tables, name, 'personId');
      const rawOpts: unknown = opts;
      if (typeof rawOpts !== 'object' || rawOpts === null) {
        throw new ScopeViolation('invalid_query', name);
      }
      for (const k of Object.keys(opts)) {
        if (!TREND_OPTION_KEYS.has(k)) throw new ScopeViolation('invalid_query', name);
      }
      const found = peerEntryOf(peer, name, cols);
      if (!found?.cats.includes('measurements')) return { shared: false };
      const { entry } = found;
      const facets = entry.facets as FacetMap<Record<string, unknown>>;
      const declared = entry.series ?? {};
      const series = Object.hasOwn(declared, opts.series) ? declared[opts.series] : undefined;
      if (!series) throw new ScopeViolation('invalid_query', name);
      const dateCol = column(series.date);
      const valueCol = column(series.value);
      const dateTag = tagOf(facets, series.date);
      if (
        dateCol.columnType !== 'PgDateString' ||
        dateTag === 'self' ||
        !NUMERIC_COLUMN_TYPES.has(valueCol.columnType) ||
        !SERIES_VALUE_FACETS.includes(tagOf(facets, series.value))
      ) {
        throw new ScopeViolation('invalid_query', name);
      }
      const gates: (SQL | undefined)[] = [
        inArray(person.shareMeasurements, ['trend', 'full']),
        SERIES_DATE_FACETS.includes(dateTag) ? undefined : facetGate(dateTag, name),
      ];
      const by: readonly string[] = series.by ?? [];
      // Every `by` column is a coarse discriminator (text, enum, boolean), never an id, date or number.
      for (const k of by) {
        if (!TREND_TAG_COLUMN_TYPES.has(column(k).columnType)) {
          throw new ScopeViolation('invalid_query', name);
        }
      }
      const filters: SQL[] = [];
      const filter: unknown = opts.filter ?? {};
      if (typeof filter !== 'object' || filter === null || Array.isArray(filter)) {
        throw new ScopeViolation('invalid_query', name);
      }
      for (const [k, v] of Object.entries(filter)) {
        const tag = tagOf(facets, k);
        // The value column is tagged `measurements`, so the facet check already excludes it.
        const ok =
          by.includes(k) &&
          k !== series.date &&
          SERIES_BY_FACETS.includes(tag) &&
          (typeof v === 'string' ||
            typeof v === 'boolean' ||
            (typeof v === 'number' && Number.isFinite(v)));
        if (!ok) throw new ScopeViolation('invalid_query', name);
        gates.push(facetGate(tag, name));
        filters.push(eq(column(k), v));
      }
      // Completed ISO weeks only (ADR-062): rows before the Monday of the household's current
      // week, so entries made this week cannot be observed day by day while it runs.
      const currentMonday = weekStart(localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE));
      const completed = lt(dateCol, currentMonday);
      // Non-finite values are ignored, as `trendOf` does.
      const finite = sql`${valueCol}::float8 not in ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)`;
      const frozen = Object.freeze({ ...cols });
      const own = eq(scopeCol, person.id);
      const on = and(own, entry.rows?.(frozen as never, OPS), completed, finite, ...filters) ?? own;
      // Weekly means of the two latest completed ISO weeks (Monday start, as `trendOf`): the read
      // is bounded to two rows and no raw value or day leaves SQL. The cast keeps `date_trunc`
      // independent of the session time zone.
      const week = sql<
        string | null
      >`to_char(date_trunc('week', ${dateCol}::timestamp), 'YYYY-MM-DD')`;
      const mean = sql<number | null>`avg(${valueCol}::float8)`.mapWith(Number);
      const rows = await db
        .select({ subjectId: person.id, week, mean })
        .from(person)
        .leftJoin(table, on)
        .where(subject(and(...gates)))
        .groupBy(person.id, week)
        .orderBy(sql`${week} desc nulls last`)
        .limit(2);
      const subjectId = single(rows);
      if (subjectId === null) return { shared: false };
      const points = rows.flatMap(({ week: w, mean: m }) =>
        typeof w === 'string' && typeof m === 'number' ? [{ date: w, value: m }] : [],
      );
      return { shared: true, subjectId, trend: trendOf(points) };
    },
  } satisfies PeerAccess<Tables>);
}

/** A `ScopedDb` over `registry` (tests add probe tables); production uses `scopedDb`. */
const systemClock: Clock = () => new Date();

export function createScopedDb<R extends Registry>(
  db: Db,
  scope: Scope,
  registry: R,
  clock: Clock = systemClock,
): ScopedDb<R> {
  const sdb: ScopedDb<R> = {
    scope,
    invites: inviteOps(db, scope, clock),
    weekPlanning: weekPlanningOps(db, scope),
    shopping: shoppingOps(db, scope),
    own: access(db, registry.person, 'personId', scope.personId),
    shared: access(db, registry.shared, 'householdId', scope.householdId),
    peer: peerAccess(db, scope, registry.person, registry.peer, clock),
    async household() {
      const [row] = await db
        .select({ id: household.id, name: household.name })
        .from(household)
        .where(eq(household.id, scope.householdId));
      if (!row) throw new ScopeViolation('unknown_table', 'household');
      return { id: row.id, name: row.name };
    },
    async members() {
      const rows = await db
        .select({
          id: person.id,
          displayName: person.displayName,
          role: person.role,
          ...SHARING_FIELDS,
        })
        .from(person)
        .where(eq(person.householdId, scope.householdId));
      return rows
        .sort((a, b) => (a.role === b.role ? 0 : a.role === 'owner' ? -1 : 1))
        .map((r) => ({
          id: r.id,
          displayName: r.displayName,
          role: r.role,
          isSelf: r.id === scope.personId,
          sharing: sharingFromRow(r),
        }));
    },
    async setSharing(patch) {
      const parsed = parseSharingPatch(patch);
      if (!parsed.ok) throw new ScopeViolation('invalid_query', 'person');
      const set: Partial<SharingRow> = {};
      for (const [k, v] of Object.entries(parsed.value) as [keyof SharingPrefs, unknown][]) {
        Object.assign(set, { [SHARING_FIELD_OF[k]]: v });
      }
      const [row] = await db
        .update(person)
        .set(set)
        .where(eq(person.id, scope.personId))
        .returning(SHARING_FIELDS);
      if (!row) throw new ScopeViolation('unknown_table', 'person');
      return sharingFromRow(row);
    },
    async portionPref() {
      const [row] = await db
        .select({ portionScale: person.portionScale })
        .from(person)
        .where(eq(person.id, scope.personId));
      return toPortionPref(row?.portionScale);
    },
    async setPortionPref(pref) {
      const parsed = parsePortionPref(pref);
      if (!parsed.ok) throw new ScopeViolation('invalid_query', 'person');
      const [row] = await db
        .update(person)
        .set({ portionScale: parsed.value.scale })
        .where(eq(person.id, scope.personId))
        .returning({ portionScale: person.portionScale });
      if (!row) throw new ScopeViolation('unknown_table', 'person');
      return toPortionPref(row.portionScale);
    },
    async leftoverPref() {
      const [row] = await db
        .select({ eatsLeftovers: person.eatsLeftovers })
        .from(person)
        .where(eq(person.id, scope.personId));
      return toLeftoverPref(row?.eatsLeftovers);
    },
    async setLeftoverPref(pref) {
      const parsed = parseLeftoverPref(pref);
      if (!parsed.ok) throw new ScopeViolation('invalid_query', 'person');
      const [row] = await db
        .update(person)
        .set({ eatsLeftovers: parsed.value.eatsLeftovers })
        .where(eq(person.id, scope.personId))
        .returning({ eatsLeftovers: person.eatsLeftovers });
      if (!row) throw new ScopeViolation('unknown_table', 'person');
      return toLeftoverPref(row.eatsLeftovers);
    },
    async renameHousehold(name) {
      if (!can(scope.role, 'renameHousehold')) return { ok: false, code: 'FORBIDDEN_ROLE' };
      const parsed = parseHouseholdName({ name });
      if (parsed === undefined) return { ok: false, code: 'INVALID_HOUSEHOLD_NAME' };
      const [row] = await db
        .update(household)
        .set({ name: parsed })
        .where(eq(household.id, scope.householdId))
        .returning({ id: household.id, name: household.name });
      if (!row) throw new ScopeViolation('unknown_table', 'household');
      return { ok: true, value: row };
    },
    transaction<T>(fn: (sdb: ScopedDb<R>) => Promise<T>): Promise<T> {
      return db.transaction((tx) => fn(createScopedDb(tx, scope, registry, clock)));
    },
  };
  return Object.freeze(sdb);
}

export function scopedDb(db: Db, scope: Scope, clock: Clock = systemClock): ScopedDb {
  return createScopedDb(db, scope, PROD_REGISTRY, clock);
}

/** The session user's `ScopedDb`, or null when they have no household yet. */
export type ScopeResolver = (userId: string) => Promise<ScopedDb | null>;

/**
 * Binds the trusted `Db` into a resolver, so middleware outside `server/db` gets the capability
 * without ever holding the raw handle (ADR-051).
 */
export function scopeResolver(db: Db, clock: Clock = systemClock): ScopeResolver {
  return async (userId) => {
    const scope = await resolveScope(db, userId);
    return scope ? scopedDb(db, scope, clock) : null;
  };
}

/** A household member as MCP tools see them: no person id and no sharing switches. */
export interface McpMember {
  displayName: string;
  role: Role;
  isSelf: boolean;
}

/**
 * What an MCP transaction callback gets (spec 022b, ADR-074): the caller's own and shared data on
 * one transaction, nothing else.
 */
export type McpTxDb = Pick<ScopedDb, 'scope' | 'own' | 'shared'>;

/**
 * The capability MCP tools get (spec 013b): an ALLOW-LIST of the caller's own data, household-shared
 * data, the household, a reduced member list and a narrowed `transaction` (022b). Nothing else of
 * `ScopedDb` (no `peer`, the other member's data is never shared with Claude, 013a; no
 * `setSharing`, `renameHousehold` or `invites`). A new `ScopedDb` method is never exposed by
 * default.
 */
export type McpScopedDb = Pick<ScopedDb, 'scope' | 'own' | 'shared' | 'household'> & {
  /** The scope's household members, owner first: display name, role and `isSelf` only. */
  members(): Promise<McpMember[]>;
  /** Runs `fn` on one transaction with only `scope`, `own` and `shared` (ADR-074). */
  transaction<T>(fn: (tx: McpTxDb) => Promise<T>): Promise<T>;
};

/** The one key list the MCP capability is built from (and tested against). */
export const MCP_CAPABILITY_KEYS = [
  'scope',
  'own',
  'shared',
  'household',
  'members',
  'transaction',
] as const satisfies readonly (keyof McpScopedDb)[];

export type McpScopeResolver = (userId: string) => Promise<McpScopedDb | null>;

export function mcpScopeResolver(db: Db, clock: Clock = systemClock): McpScopeResolver {
  return async (userId) => {
    const scope = await resolveScope(db, userId);
    if (!scope) return null;
    const full = scopedDb(db, scope, clock);
    const source = {
      scope: full.scope,
      own: full.own,
      shared: full.shared,
      household: () => full.household(),
      members: async () => {
        const rows = await db
          .select({ id: person.id, displayName: person.displayName, role: person.role })
          .from(person)
          .where(eq(person.householdId, scope.householdId));
        return rows
          .sort((a, b) => (a.role === b.role ? 0 : a.role === 'owner' ? -1 : 1))
          .map((r) => ({
            displayName: r.displayName,
            role: r.role,
            isSelf: r.id === scope.personId,
          }));
      },
      transaction: <T>(fn: (tx: McpTxDb) => Promise<T>) =>
        full.transaction((tx) =>
          fn(Object.freeze({ scope: tx.scope, own: tx.own, shared: tx.shared })),
        ),
    } satisfies McpScopedDb;
    return Object.freeze(
      Object.fromEntries(MCP_CAPABILITY_KEYS.map((k) => [k, source[k]])) as McpScopedDb,
    );
  };
}
