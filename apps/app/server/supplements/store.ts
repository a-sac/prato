/**
 * Supplement store (spec 025f). Uses only `scope`, `own` and `transaction` of the caller's
 * `ScopedDb` (012), typed as `SupplementStoreDb` so 025h's narrowed MCP capability can call it too:
 * every read and write is the caller's own `supplement` / `supplement_log` rows. Specs are
 * validated (AC1) before any write and re-validated on read; the whole own list is checked after
 * each write (AC4); log writes are decided by the domain `logDecision` (AC8). Issues carry codes,
 * paths and numbers only; nothing here logs a name, note or dose.
 */
import {
  addDays,
  isIsoDate,
  type Issue,
  type IsoDate,
  LOG_WINDOW_DAYS,
  logDecision,
  type LogStatus,
  SUPPLEMENT_SOURCES,
  type Supplement,
  type SupplementIssueCode,
  supplementKey,
  type SupplementLog,
  type SupplementSource,
  type SupplementSpec,
  validateSupplementSet,
  validateSupplementSpec,
} from '@prato/domain';
import { isUniqueViolation } from '../db/errors.ts';
import type { PROD_REGISTRY, Row as DbRow, ScopedDb } from '../db/scoped.ts';

/** What the store reads and writes through: the caller's scope and own rows. */
export type SupplementTxDb = Pick<ScopedDb, 'scope' | 'own'>;
export type SupplementStoreDb = SupplementTxDb & {
  transaction<T>(fn: (tx: SupplementTxDb) => Promise<T>): Promise<T>;
};

export type SupplementIssue = Issue<SupplementIssueCode>;
export type StoreResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: 'invalid'; readonly issues: readonly SupplementIssue[] }
  | { readonly ok: false; readonly error: 'notFound' };

/** Who wrote a log: the app (025f) or the user's Claude (025h). */
export type LogSource = 'app' | 'claude';

/**
 * A stored spec that no longer validates: a 500, never overwritten. Carries issue codes only; the
 * message and the log line never hold the stored text.
 */
export class StoredSupplementInvalid extends Error {
  override readonly name = 'StoredSupplementInvalid';
  constructor(readonly codes: readonly SupplementIssueCode[]) {
    super('stored_supplement_invalid');
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const invalid = (issues: readonly SupplementIssue[]) =>
  ({ ok: false, error: 'invalid', issues }) as const;
const notFound = { ok: false, error: 'notFound' } as const;
const prefix = (p: string, path: string): string => (path === '' ? p : `${p}.${path}`);

/** The boundary trims `name` and `notes`; the validator never normalises (ADR-027). */
function trimSpec(x: unknown): unknown {
  if (!isObj(x)) return x;
  const out: Obj = { ...x };
  for (const k of ['name', 'notes']) {
    const v = out[k];
    if (typeof v === 'string') out[k] = v.trim();
  }
  return out;
}

const isSource = (v: unknown): v is SupplementSource =>
  typeof v === 'string' && (SUPPLEMENT_SOURCES as readonly string[]).includes(v);

/** Validates `{ spec, source }` input (paths prefixed `spec.` and `source`). */
function parseInput(
  rawSpec: unknown,
  rawSource: unknown,
):
  | { ok: true; spec: SupplementSpec; source: SupplementSource }
  | { ok: false; issues: SupplementIssue[] } {
  const issues: SupplementIssue[] = [];
  const spec = validateSupplementSpec(trimSpec(rawSpec));
  if (!spec.ok) {
    for (const i of spec.issues ?? []) issues.push({ ...i, path: prefix('spec', i.path) });
  }
  if (typeof rawSource !== 'string') issues.push({ code: 'badShape', path: 'source' });
  else if (!isSource(rawSource)) issues.push({ code: 'unknownValue', path: 'source' });
  if (!spec.ok || !isSource(rawSource) || issues.length > 0) return { ok: false, issues };
  return { ok: true, spec: spec.value, source: rawSource };
}

type Row = Pick<
  DbRow<(typeof PROD_REGISTRY)['person']['supplement']>,
  'id' | 'spec' | 'source' | 'stoppedOn'
>;

/** A stored row as a domain item; throws `StoredSupplementInvalid` (codes only) if it fails AC1. */
function toSupplement(r: Row): Supplement {
  const v = validateSupplementSpec(r.spec);
  if (!v.ok) {
    const codes = [...new Set((v.issues ?? []).map((i) => i.code))];
    console.error(`supplement_stored_invalid:${codes.join(',')}`);
    throw new StoredSupplementInvalid(codes);
  }
  if (r.stoppedOn !== null && !isIsoDate(r.stoppedOn)) {
    console.error('supplement_stored_invalid:badDate');
    throw new StoredSupplementInvalid(['badDate']);
  }
  return { id: r.id, spec: v.value, source: r.source, stoppedOn: r.stoppedOn };
}

/** The caller's whole list (active and stopped), every spec re-validated. */
export async function listSupplements(sdb: SupplementTxDb): Promise<Supplement[]> {
  const rows = await sdb.own.select('supplement', {
    orderBy: [{ column: 'createdAt' }, { column: 'id' }],
  });
  return rows.map(toSupplement);
}

/** Active first, then by name key, then id. */
export function sortForList(items: readonly Supplement[]): Supplement[] {
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...items].sort(
    (a, b) =>
      Number(a.stoppedOn !== null) - Number(b.stoppedOn !== null) ||
      cmp(supplementKey(a.spec.name), supplementKey(b.spec.name)) ||
      cmp(a.id, b.id),
  );
}

/** AC4 over the list after a write, mapped to the written item's fields. */
function checkSet(items: readonly Supplement[]): SupplementIssue[] {
  const v = validateSupplementSet(items);
  if (v.ok) return [];
  return (v.issues ?? []).map((i) =>
    i.code === 'duplicateName' ? { code: 'duplicateName', path: 'spec.name' } : i,
  );
}

const DUPLICATE: readonly SupplementIssue[] = [{ code: 'duplicateName', path: 'spec.name' }];
const PENDING_ID = 'pending';

/** Creates an item (`source` is set only by the app or, as `self`, by 025h). */
export async function createSupplement(
  sdb: SupplementStoreDb,
  rawSpec: unknown,
  rawSource: unknown,
): Promise<StoreResult<Supplement>> {
  const input = parseInput(rawSpec, rawSource);
  if (!input.ok) return invalid(input.issues);
  const { spec, source } = input;
  try {
    return await sdb.transaction(async (tx) => {
      const items = await listSupplements(tx);
      const issues = checkSet([...items, { id: PENDING_ID, spec, source, stoppedOn: null }]);
      if (issues.length > 0) return invalid(issues);
      const [row] = await tx.own.insert('supplement', {
        spec,
        nameKey: supplementKey(spec.name),
        source,
        stoppedOn: null,
      });
      if (!row) throw new Error('insert_failed');
      return { ok: true, value: toSupplement(row) } as const;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return invalid(DUPLICATE);
    throw err;
  }
}

/** Earliest stop date Postgres `date` and the store accept (year 0000 is not a Postgres date). */
const MIN_STOP_DATE = '0001-01-01';

/**
 * `stoppedOn` must be null or a real date from year 1 up to `today`. A future stop date would be
 * "stopped" for the set check and the unique index but still due on today's list (AC4).
 */
function stopIssue(raw: unknown, today: IsoDate): SupplementIssue | null {
  if (raw === null) return null;
  if (typeof raw !== 'string') return { code: 'badShape', path: 'stoppedOn' };
  if (!isIsoDate(raw) || raw < MIN_STOP_DATE) return { code: 'badDate', path: 'stoppedOn' };
  if (raw > today) return { code: 'futureDate', path: 'stoppedOn' };
  return null;
}

/** Replaces spec, source and stop date (not after `today`) of an own item. */
export async function updateSupplement(
  sdb: SupplementStoreDb,
  id: string,
  rawSpec: unknown,
  rawSource: unknown,
  rawStoppedOn: unknown,
  today: IsoDate,
): Promise<StoreResult<Supplement>> {
  const input = parseInput(rawSpec, rawSource);
  const stop = stopIssue(rawStoppedOn, today);
  const stopIssues: SupplementIssue[] = stop === null ? [] : [stop];
  if (!input.ok || stopIssues.length > 0) {
    return invalid([...(input.ok ? [] : input.issues), ...stopIssues]);
  }
  const stoppedOn = rawStoppedOn as IsoDate | null;
  const { spec, source } = input;
  try {
    return await sdb.transaction(async (tx) => {
      const items = await listSupplements(tx);
      const at = items.findIndex((s) => s.id === id);
      if (at < 0) return notFound;
      const next: Supplement = { id, spec, source, stoppedOn };
      const issues = checkSet(items.map((s, i) => (i === at ? next : s)));
      if (issues.length > 0) return invalid(issues);
      const [row] = await tx.own.update(
        'supplement',
        { spec, nameKey: supplementKey(spec.name), source, stoppedOn },
        (t, o) => o.eq(t.id, id),
      );
      if (!row) return notFound;
      return { ok: true, value: toSupplement(row) } as const;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return invalid(DUPLICATE);
    throw err;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Deletes an own item and (cascade) its logs; unknown or foreign ids delete nothing. */
export async function deleteSupplement(sdb: SupplementTxDb, id: string): Promise<void> {
  if (!UUID.test(id)) return;
  await sdb.own.delete('supplement', (t, o) => o.eq(t.id, id));
}

/** The caller's logs on one day. */
export async function logsOn(sdb: SupplementTxDb, date: IsoDate): Promise<SupplementLog[]> {
  const rows = await sdb.own.select('supplement_log', { where: (t, o) => o.eq(t.takenOn, date) });
  return rows.map((r) => ({ supplementId: r.supplementId, date: r.takenOn, status: r.status }));
}

/** `date` within the AC8 window ending `today`, or the one issue that rejects it (path `date`). */
export function windowIssue(date: unknown, today: IsoDate): SupplementIssue | null {
  if (!isIsoDate(date)) return { code: 'badDate', path: 'date' };
  if (date > today) return { code: 'futureDate', path: 'date' };
  if (date < addDays(today, -LOG_WINDOW_DAYS)) return { code: 'tooOld', path: 'date' };
  return null;
}

export interface LogWrite {
  readonly supplementId: string;
  readonly date: IsoDate;
  readonly status: LogStatus | null;
}

/** Sets (`taken` / `skipped`) or clears (`null`) one log; one row per item per day. */
export async function writeLog(
  sdb: SupplementStoreDb,
  op: LogWrite,
  today: IsoDate,
  source: LogSource,
): Promise<StoreResult<LogWrite>> {
  const run = () =>
    sdb.transaction(async (tx): Promise<StoreResult<LogWrite>> => {
      const items = await listSupplements(tx);
      // A clear skips the `stopped` check: a log on or after a later stop date must stay clearable.
      const d = logDecision(
        op.status === null ? items.map((s) => ({ ...s, stoppedOn: null })) : items,
        op,
        today,
      );
      if (!d.ok) {
        const issues = d.issues ?? [];
        return issues.some((i) => i.code === 'unknownSupplement') ? notFound : invalid(issues);
      }
      const { supplementId, date } = d.value;
      if (d.value.kind === 'clear' || d.value.status === undefined) {
        await tx.own.delete('supplement_log', (t, o) =>
          o.and(o.eq(t.supplementId, supplementId), o.eq(t.takenOn, date)),
        );
        return { ok: true, value: { supplementId, date, status: null } };
      }
      const status = d.value.status;
      const updated = await tx.own.update('supplement_log', { status, source }, (t, o) =>
        o.and(o.eq(t.supplementId, supplementId), o.eq(t.takenOn, date)),
      );
      if (updated.length === 0) {
        await tx.own.insert('supplement_log', { supplementId, takenOn: date, status, source });
      }
      return { ok: true, value: { supplementId, date, status } };
    });
  try {
    return await run();
  } catch (err) {
    // A concurrent first write for the same day won the insert: ours becomes the update.
    if (isUniqueViolation(err)) return run();
    throw err;
  }
}
