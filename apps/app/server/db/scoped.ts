/**
 * The scoping capability (spec 012, ADR-051). Route and MCP code never hold `Db`: they get a
 * `ScopedDb` bound to a `Scope` minted here from the authenticated user. Person-private tables are
 * filtered and forced on `person_id`, household-shared tables on `household_id`, and `household` /
 * `person` are reachable only through fixed projections. Tables are addressed by registry name.
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  type InferInsertModel,
  type InferSelectModel,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  not,
  or,
  type SQL,
} from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import {
  can,
  type DietCategory,
  parseSharingPatch,
  type SharingPrefs,
  toMeasurementLevel,
  type Trend,
  trendOf,
} from '@prato/domain';
import { type Clock, inviteOps, type InviteOps } from './invites.ts';
import { parseHouseholdName } from './onboarding.ts';
import {
  household,
  householdContext,
  nutritionProfile,
  person,
  personContext,
  recipe,
} from './schema.ts';
import {
  PEER_CATEGORY,
  type PeerCategory,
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
  /** Peer category per person table (012d); a table missing here is `'self'` (fail closed). */
  peer: Readonly<Record<string, PeerCategory>>;
}

/** Requires one table per name, so a newly classified table without an entry fails typecheck. */
type TablesNamed<N extends string> = Readonly<Record<N, PgTable>> &
  Readonly<Record<string, PgTable>>;

/** Production tables by name; `scope.test.ts` asserts the keys equal PERSON/SHARED_TABLES. */
export const PROD_REGISTRY = {
  person: { nutrition_profile: nutritionProfile, person_context: personContext },
  shared: { recipe, household_context: householdContext },
  peer: PEER_CATEGORY,
} as const satisfies {
  person: TablesNamed<PersonTableName>;
  shared: TablesNamed<SharedTableName>;
  peer: Readonly<Record<PersonTableName, PeerCategory>>;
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

/** A peer read: `{ shared: false }` is the whole answer when the category is off (012d). */
export type PeerRows<T extends PgTable> =
  { shared: false } | { shared: true; subjectId: string; rows: Row<T>[] };
export type PeerTrend =
  { shared: false } | { shared: true; subjectId: string; trend: Trend | null };

export interface PeerTrendOptions<T extends PgTable> {
  /** The `date` column (ISO day) of the series. */
  date: keyof Cols<T> & string;
  /** The numeric column of the series. */
  value: keyof Cols<T> & string;
  where?: Where<T>;
}

/**
 * Read-only access to the other member's person rows (spec 012b "Decided for 012d"). The subject
 * is always the scope's other member: no method takes a person id. Each call is one statement
 * gated by the subject's sharing switch at that instant; nothing is cached.
 */
export interface PeerAccess<Tables extends Readonly<Record<string, PgTable>>> {
  /** The subject's rows when they share the table's category (`measurements` only at `full`). */
  select<N extends keyof Tables & string>(
    name: N,
    opts?: SelectOptions<Tables[N]>,
  ): Promise<PeerRows<Tables[N]>>;
  /**
   * The subject's `Trend` for a `measurements` table at level `trend` or `full`. Values stay in
   * the trusted zone; only direction and week Mondays leave it.
   */
  trend<N extends keyof Tables & string>(
    name: N,
    opts: PeerTrendOptions<Tables[N]>,
  ): Promise<PeerTrend>;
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
  /** Renames the scope's household. Owner only, checked here before any SQL. */
  renameHousehold(name: string | null): Promise<RenameHouseholdResult>;
  /** Household invites (012a), owner-gated by `can(role, 'invite')`; never via `shared`. */
  readonly invites: InviteOps;
  /** Runs `fn` with a `ScopedDb` of the same scope on one transaction. */
  transaction<T>(fn: (sdb: ScopedDb<R>) => Promise<T>): Promise<T>;
}

function access<Tables extends Readonly<Record<string, PgTable>>>(
  db: Db,
  tables: Tables,
  key: 'personId' | 'householdId',
  value: string,
): TableAccess<Tables> {
  const sqlKey = key === 'personId' ? 'person_id' : 'household_id';

  function resolve(name: string) {
    if (!Object.hasOwn(tables, name)) throw new ScopeViolation('unknown_table', name);
    const table = tables[name];
    if (!table) throw new ScopeViolation('unknown_table', name);
    const cols: Record<string, PgColumn> = getTableColumns(table);
    const scopeCol = cols[key];
    if (scopeCol?.name !== sqlKey) throw new ScopeViolation('unknown_table', name);
    const filter = (where: ((c: never, o: Ops) => SQL | undefined) | undefined): SQL => {
      const own = eq(scopeCol, value);
      const extra = where?.(Object.freeze({ ...cols }) as never, OPS);
      return (extra && and(own, extra)) ?? own;
    };
    return { table, cols, filter };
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
      const { table, cols, filter } = resolve(name);
      const order = (opts.orderBy ?? []).map(({ column, dir }) => {
        const col = Object.hasOwn(cols, column) ? cols[column] : undefined;
        if (!col) throw new ScopeViolation('invalid_query', name);
        return dir === 'desc' ? desc(col) : asc(col);
      });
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

/** Boolean switch per non-measurement diet category. */
const SWITCH_OF = {
  plan: person.sharePlan,
  goals: person.shareGoals,
  logs: person.shareLogs,
  supplements: person.shareSupplements,
  training: person.shareTraining,
} as const satisfies Record<Exclude<DietCategory, 'measurements'>, PgColumn>;

function categoriesOf(cat: PeerCategory | undefined): readonly DietCategory[] {
  if (cat === undefined || cat === 'self') return [];
  return typeof cat === 'string' ? [cat] : cat;
}

/** The SQL gate on the subject's `person` row: exact matches, so a garbage level is closed. */
function rowsGate(cats: readonly DietCategory[]): SQL | undefined {
  return or(
    ...cats.map((c) =>
      c === 'measurements' ? eq(person.shareMeasurements, 'full') : eq(SWITCH_OF[c], true),
    ),
  );
}

function peerAccess<Tables extends Readonly<Record<string, PgTable>>>(
  db: Db,
  scope: Scope,
  tables: Tables,
  categories: Readonly<Record<string, PeerCategory>>,
): PeerAccess<Tables> {
  function resolve(name: string) {
    if (!Object.hasOwn(tables, name)) throw new ScopeViolation('unknown_table', name);
    const table = tables[name];
    if (!table) throw new ScopeViolation('unknown_table', name);
    const cols: Record<string, PgColumn> = getTableColumns(table);
    const personCol = cols.personId;
    if (personCol?.name !== 'person_id') throw new ScopeViolation('unknown_table', name);
    const column = (c: string): PgColumn => {
      const col = Object.hasOwn(cols, c) ? cols[c] : undefined;
      if (!col) throw new ScopeViolation('invalid_query', name);
      return col;
    };
    const on = (where: ((c: never, o: Ops) => SQL | undefined) | undefined): SQL => {
      const own = eq(personCol, person.id);
      const extra = where?.(Object.freeze({ ...cols }) as never, OPS);
      return (extra && and(own, extra)) ?? own;
    };
    const cats = categoriesOf(Object.hasOwn(categories, name) ? categories[name] : undefined);
    return { table, cols, column, on, cats };
  }

  /** The other member of the scope's household whose `person` row passes `gate`. */
  const subject = (gate: SQL): SQL =>
    and(eq(person.householdId, scope.householdId), ne(person.id, scope.personId), gate) ?? gate;

  /**
   * Exactly one subject, or none. `person_household_role_key` already allows one partner per
   * owner; this keeps a future schema change from mixing two people's rows (fail closed).
   */
  function single(rows: readonly { subjectId: string }[]): string | null {
    const ids = new Set(rows.map((r) => r.subjectId));
    const [only] = ids;
    return ids.size === 1 && only !== undefined ? only : null;
  }

  // One statement per read: the subject's `person` row LEFT JOIN its rows, so "shared, no rows"
  // and "not shared" stay distinct without a second query.
  return Object.freeze({
    async select(name, opts = {}) {
      const { table, cols, column, on, cats } = resolve(name);
      const order = (opts.orderBy ?? []).map(({ column: c, dir }) =>
        dir === 'desc' ? desc(column(c)) : asc(column(c)),
      );
      const { limit } = opts;
      if (limit !== undefined && !(Number.isSafeInteger(limit) && limit >= 1)) {
        throw new ScopeViolation('invalid_query', name);
      }
      const gate = rowsGate(cats);
      if (!gate) return { shared: false };
      const q = db
        .select({ subjectId: person.id, row: cols })
        .from(person)
        .leftJoin(table, on(opts.where))
        .where(subject(gate))
        .orderBy(...order);
      const found = limit === undefined ? await q : await q.limit(limit);
      const subjectId = single(found);
      if (subjectId === null) return { shared: false };
      const rows = found.flatMap((r) => (r.row ? [r.row] : []));
      return { shared: true, subjectId, rows: rows as Row<Tables[typeof name]>[] };
    },
    async trend(name, opts) {
      const { table, column, on, cats } = resolve(name);
      const dateCol = column(opts.date);
      const valueCol = column(opts.value);
      if (!cats.includes('measurements')) return { shared: false };
      const found = await db
        .select({ subjectId: person.id, date: dateCol, value: valueCol })
        .from(person)
        .leftJoin(table, on(opts.where))
        .where(subject(inArray(person.shareMeasurements, ['trend', 'full'])));
      const subjectId = single(found);
      if (subjectId === null) return { shared: false };
      const points = found.flatMap(({ date, value }) => {
        const v = typeof value === 'string' ? Number(value) : value;
        return typeof date === 'string' && typeof v === 'number' ? [{ date, value: v }] : [];
      });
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
    own: access(db, registry.person, 'personId', scope.personId),
    shared: access(db, registry.shared, 'householdId', scope.householdId),
    peer: peerAccess(db, scope, registry.person, registry.peer),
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
