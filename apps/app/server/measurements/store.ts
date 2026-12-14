/**
 * Measurements and estimate-profile store (spec 025b1). Uses only `scope`, `own` and `transaction`
 * of the caller's `ScopedDb` (012), typed as `MeasurementStoreDb` so 025b3's narrowed MCP capability
 * can call the measurement and profile writes too: every read and write is the caller's own
 * `body_measurement` / `estimate_profile` rows. Inputs are validated by 025b's domain before any
 * write and stored rows are re-decoded on read. Values are stored in fixed point (g, ‰, mm).
 * Issues carry codes, paths and numbers only; nothing here logs a value.
 *
 * `setReview` is the person's claim that their dietitian reviewed the estimate (ADR-038): only the
 * app route calls it. MCP code must never call it (025b3).
 */
import {
  addDays,
  ESTIMATE_GOALS,
  type Estimate,
  type EstimateGoal,
  type EstimateIssueCode,
  type EstimateProfile,
  estimateTargets,
  type GoalIssueCode,
  type Issue,
  isIsoDate,
  type IsoDate,
  type Measurement,
  type ReviewSnapshot,
  reviewKeyOf,
  reviewSnapshot,
  validateEstimateGoal,
  validateEstimateProfile,
  validateMeasurement,
} from '@prato/domain';
import { retryOnUnique } from '../db/errors.ts';
import type { PROD_REGISTRY, Row as DbRow, ScopedDb } from '../db/scoped.ts';

export type MeasurementTxDb = Pick<ScopedDb, 'scope' | 'own'>;
export type MeasurementStoreDb = MeasurementTxDb & {
  transaction<T>(fn: (tx: MeasurementTxDb) => Promise<T>): Promise<T>;
};

export type StoreIssue = Issue<EstimateIssueCode | GoalIssueCode>;
export type StoreResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: 'invalid'; readonly issues: readonly StoreIssue[] };

/** Who wrote a measurement: the app (025b2) or the user's Claude (025b3). */
export type MeasurementSource = 'app' | 'claude';

/** A list entry as the API returns it: absent values are `null`. */
export interface MeasurementEntry {
  readonly date: IsoDate;
  readonly weightKg: number | null;
  readonly bodyFatPct: number | null;
  readonly waistCm: number | null;
}

/** The stored profile with the stated goal (ADR-038 Q1). No id, no review. */
export interface StoredProfile extends EstimateProfile {
  readonly goal: EstimateGoal | null;
  readonly sportContext: string | null;
}

export type EstimateView =
  | { readonly status: 'ok'; readonly estimate: Estimate }
  | { readonly status: 'needsInput'; readonly missing: readonly ('profile' | 'weight')[] }
  | { readonly status: 'unavailable' };

/** Default and maximum `limit` of `GET /api/me/measurements`. */
export const MEASUREMENTS_DEFAULT_LIMIT = 90;
export const MEASUREMENTS_MAX_LIMIT = 400;

/**
 * Rows read for an estimate: from this many days before the latest weighing. Exact, because a
 * usable body-fat reading is ≤ 90 days before it and its nearest weighing is never farther than
 * the latest weighing itself (another ≤ 90 days).
 */
export const ESTIMATE_WINDOW_DAYS = 180;

/**
 * A stored row that no longer decodes: a 500, never overwritten. Carries codes only; the message
 * and the log line never hold a value.
 */
export class StoredEstimateInvalid extends Error {
  override readonly name = 'StoredEstimateInvalid';
  constructor(readonly codes: readonly string[]) {
    super('stored_estimate_invalid');
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const invalid = (issues: readonly StoreIssue[]) =>
  ({ ok: false, error: 'invalid', issues }) as const;

type MeasurementRow = Pick<
  DbRow<(typeof PROD_REGISTRY)['person']['body_measurement']>,
  'measuredOn' | 'weightG' | 'bodyFatPermille' | 'waistMm'
>;
type ProfileRow = DbRow<(typeof PROD_REGISTRY)['person']['estimate_profile']>;

function fail(codes: readonly string[]): never {
  const unique = [...new Set(codes)];
  console.error(`estimate_stored_invalid:${unique.join(',')}`);
  throw new StoredEstimateInvalid(unique);
}

/** Fixed point to the domain's units (exact: integer ÷ power of ten). */
function toEntry(r: MeasurementRow): MeasurementEntry {
  if (!isIsoDate(r.measuredOn)) fail(['badDate']);
  return {
    date: r.measuredOn,
    weightKg: r.weightG === null ? null : r.weightG / 1000,
    bodyFatPct: r.bodyFatPermille === null ? null : r.bodyFatPermille / 10,
    waistCm: r.waistMm === null ? null : r.waistMm / 10,
  };
}

function toMeasurement(e: MeasurementEntry): Measurement {
  return {
    date: e.date,
    ...(e.weightKg === null ? {} : { weightKg: e.weightKg }),
    ...(e.bodyFatPct === null ? {} : { bodyFatPct: e.bodyFatPct }),
    ...(e.waistCm === null ? {} : { waistCm: e.waistCm }),
  };
}

/** The caller's newest `limit` entries (strictly before `before`, if given), newest first. */
export async function listMeasurements(
  sdb: MeasurementTxDb,
  limit: number,
  before?: IsoDate,
): Promise<MeasurementEntry[]> {
  const rows = await sdb.own.select('body_measurement', {
    ...(before === undefined ? {} : { where: (t, o) => o.lt(t.measuredOn, before) }),
    orderBy: [{ column: 'measuredOn', dir: 'desc' }],
    limit,
  });
  return rows.map(toEntry);
}

/** The caller's entry for `date`, or `null` (whatever page it falls on). */
export async function getMeasurement(
  sdb: MeasurementTxDb,
  date: IsoDate,
): Promise<MeasurementEntry | null> {
  const [row] = await sdb.own.select('body_measurement', {
    where: (t, o) => o.eq(t.measuredOn, date),
    limit: 1,
  });
  return row ? toEntry(row) : null;
}

/** The values of `raw` with the path date; extra keys (a forged id) are ignored. */
function measurementInput(date: string, raw: unknown): unknown {
  if (!isObj(raw)) return raw;
  return { date, weightKg: raw.weightKg, bodyFatPct: raw.bodyFatPct, waistCm: raw.waistCm };
}

/** Replaces the caller's entry for `date` (insert or update; one entry per day). */
export async function putMeasurement(
  sdb: MeasurementStoreDb,
  date: string,
  raw: unknown,
  today: IsoDate,
  source: MeasurementSource,
): Promise<StoreResult<MeasurementEntry>> {
  const v = validateMeasurement(measurementInput(date, raw), today);
  if (!v.ok) return invalid(v.issues ?? []);
  const m = v.value;
  const values = {
    weightG: m.weightKg === undefined ? null : Math.round(m.weightKg * 10) * 100,
    bodyFatPermille: m.bodyFatPct === undefined ? null : Math.round(m.bodyFatPct * 10),
    waistMm: m.waistCm === undefined ? null : Math.round(m.waistCm * 2) * 5,
    source,
  };
  return { ok: true, value: toEntry(await upsertMeasurement(sdb, m.date, values)) };
}

/**
 * Sets only the values sent for `date` (insert or update), keeping the others in the same
 * statement: no prior read, so a parallel patch of another value on the same day is never lost.
 */
export async function patchMeasurement(
  sdb: MeasurementStoreDb,
  date: string,
  raw: unknown,
  today: IsoDate,
  source: MeasurementSource,
): Promise<StoreResult<MeasurementEntry>> {
  const v = validateMeasurement(measurementInput(date, raw), today);
  if (!v.ok) return invalid(v.issues ?? []);
  const m = v.value;
  const values = {
    ...(m.weightKg === undefined ? {} : { weightG: Math.round(m.weightKg * 10) * 100 }),
    ...(m.bodyFatPct === undefined ? {} : { bodyFatPermille: Math.round(m.bodyFatPct * 10) }),
    ...(m.waistCm === undefined ? {} : { waistMm: Math.round(m.waistCm * 2) * 5 }),
    source,
  };
  return { ok: true, value: toEntry(await upsertMeasurement(sdb, m.date, values)) };
}

async function upsertMeasurement(
  sdb: MeasurementStoreDb,
  date: IsoDate,
  values: {
    weightG?: number | null;
    bodyFatPermille?: number | null;
    waistMm?: number | null;
    source: MeasurementSource;
  },
): Promise<MeasurementRow> {
  // A parallel first write for the same day wins the insert: the retry becomes the update.
  return retryOnUnique(() =>
    sdb.transaction(async (tx) => {
      const [updated] = await tx.own.update('body_measurement', values, (t, o) =>
        o.eq(t.measuredOn, date),
      );
      if (updated) return updated;
      const [inserted] = await tx.own.insert('body_measurement', { measuredOn: date, ...values });
      if (!inserted) throw new Error('insert_failed');
      return inserted;
    }),
  );
}

/** Deletes the caller's entry for `date`, if any. `false` when `date` is not a date. */
export async function deleteMeasurement(sdb: MeasurementTxDb, date: string): Promise<boolean> {
  if (!isIsoDate(date)) return false;
  await sdb.own.delete('body_measurement', (t, o) => o.eq(t.measuredOn, date));
  return true;
}

const isGoal = (v: unknown): v is EstimateGoal =>
  typeof v === 'string' && (ESTIMATE_GOALS as readonly string[]).includes(v);

/**
 * A stored profile, re-validated. An age that left 18–100 since the write (only `birthYear`
 * out of bounds) still reads, so the person sees and fixes it; the estimate is then unavailable.
 */
function toProfile(r: ProfileRow, today: IsoDate): StoredProfile {
  const profile = {
    sex: r.sex,
    birthYear: r.birthYear,
    heightCm: r.heightMm / 10,
    dailyActivity: r.dailyActivity,
    trainingDay: r.trainingDay,
    trainingDaysPerWeek: r.trainingDaysPerWeek,
  };
  const v = validateEstimateProfile(profile, today);
  const blocking = v.ok
    ? []
    : (v.issues ?? []).filter((i) => !(i.code === 'outOfBounds' && i.path === 'birthYear'));
  if (blocking.length > 0) fail(blocking.map((i) => i.code));
  if (r.goal !== null && !isGoal(r.goal)) fail(['unknownValue']);
  return {
    ...(v.ok ? v.value : (profile as EstimateProfile)),
    goal: r.goal,
    sportContext: r.sportContext,
  };
}

/** A malformed stored review reads as none: the estimate then shows `pending` (fail closed). */
function toReview(raw: unknown): ReviewSnapshot | null {
  if (!isObj(raw)) return null;
  const { key, weightKg, bodyFatPct } = raw;
  if (typeof key !== 'string' || typeof weightKg !== 'number') return null;
  if (bodyFatPct !== null && typeof bodyFatPct !== 'number') return null;
  return { key, weightKg, bodyFatPct };
}

async function profileRow(sdb: MeasurementTxDb): Promise<ProfileRow | null> {
  const [row] = await sdb.own.select('estimate_profile', { limit: 1 });
  return row ?? null;
}

/** The caller's profile, or `null` before the first save. */
export async function readProfile(
  sdb: MeasurementTxDb,
  today: IsoDate,
): Promise<StoredProfile | null> {
  const row = await profileRow(sdb);
  return row ? toProfile(row, today) : null;
}

const PROFILE_KEYS = [
  'sex',
  'birthYear',
  'heightCm',
  'dailyActivity',
  'trainingDay',
  'trainingDaysPerWeek',
] as const;

/**
 * Creates or replaces the caller's profile (AC2) and stated goal. The stored review is kept only
 * while its key matches the new profile; otherwise it is cleared in the same write (025b AC9), so a
 * later revert does not bring it back. Extra keys (a forged id) are ignored.
 */
export async function putProfile(
  sdb: MeasurementStoreDb,
  raw: unknown,
  today: IsoDate,
): Promise<StoreResult<StoredProfile>> {
  const r = await retryOnUnique(() => sdb.transaction((tx) => writeProfile(tx, raw, today)));
  return r.ok ? { ok: true, value: toProfile(r.value, today) } : r;
}

/**
 * Merges `patch` over the caller's stored profile and writes it as `putProfile` does. The row is
 * locked before it is read, so a parallel patch merges over this one's result, never a stale copy.
 */
export async function patchProfile(
  sdb: MeasurementStoreDb,
  patch: Readonly<Record<string, unknown>>,
  today: IsoDate,
): Promise<StoreResult<StoredProfile>> {
  const r = await retryOnUnique(() =>
    sdb.transaction(async (tx) => {
      // A no-op update takes the row lock and returns the latest committed row.
      const [locked] = await tx.own.update('estimate_profile', { updatedAt: new Date() }, (t, o) =>
        o.isNotNull(t.id),
      );
      const prev = locked ? toProfile(locked, today) : null;
      return writeProfile(tx, { ...prev, ...patch }, today);
    }),
  );
  return r.ok ? { ok: true, value: toProfile(r.value, today) } : r;
}

/** Validates `raw` and writes it on `tx`, resetting a review whose key no longer matches. */
async function writeProfile(
  tx: MeasurementTxDb,
  raw: unknown,
  today: IsoDate,
): Promise<StoreResult<ProfileRow>> {
  if (!isObj(raw)) return invalid([{ code: 'badShape', path: '' }]);
  const issues: StoreIssue[] = [];
  const picked: Obj = {};
  for (const k of PROFILE_KEYS) picked[k] = raw[k];
  const p = validateEstimateProfile(picked, today);
  if (!p.ok) issues.push(...(p.issues ?? []));
  const g = validateEstimateGoal({ goal: raw.goal, sportContext: raw.sportContext });
  if (!g.ok) issues.push(...(g.issues ?? []));
  if (!p.ok || !g.ok) return invalid(issues);
  const profile = p.value;
  const values = {
    sex: profile.sex,
    birthYear: profile.birthYear,
    heightMm: Math.round(profile.heightCm * 2) * 5,
    dailyActivity: profile.dailyActivity,
    trainingDay: profile.trainingDay,
    trainingDaysPerWeek: profile.trainingDaysPerWeek,
    goal: g.value.goal,
    sportContext: g.value.sportContext,
  };
  // The key as the estimate will see it (height read back from millimetres).
  const key = reviewKeyOf({ ...profile, heightCm: values.heightMm / 10 });
  const prev = await profileRow(tx);
  // A changed profile resets the review for good (AC9): changing it back needs a new one.
  const reset = prev !== null && toReview(prev.review)?.key !== key;
  const [updated] = await tx.own.update(
    'estimate_profile',
    reset ? { ...values, review: null } : values,
    (t, o) => o.isNotNull(t.id),
  );
  if (updated) return { ok: true, value: updated };
  const [inserted] = await tx.own.insert('estimate_profile', values);
  if (!inserted) throw new Error('insert_failed');
  return { ok: true, value: inserted };
}

/** The entries an estimate needs (see `ESTIMATE_WINDOW_DAYS`), plus the latest body-fat reading. */
async function estimateEntries(sdb: MeasurementTxDb): Promise<Measurement[]> {
  const [latest] = await sdb.own.select('body_measurement', {
    where: (t, o) => o.isNotNull(t.weightG),
    orderBy: [{ column: 'measuredOn', dir: 'desc' }],
    limit: 1,
  });
  if (!latest) return [];
  const from = addDays(latest.measuredOn, -ESTIMATE_WINDOW_DAYS);
  const rows = await sdb.own.select('body_measurement', {
    where: (t, o) => o.gte(t.measuredOn, from),
  });
  const [bf] = await sdb.own.select('body_measurement', {
    where: (t, o) => o.isNotNull(t.bodyFatPermille),
    orderBy: [{ column: 'measuredOn', dir: 'desc' }],
    limit: 1,
  });
  // The latest reading outside the window still raises `bodyFatIgnored`.
  if (bf && bf.measuredOn < from) rows.push(bf);
  return rows.map((r) => toMeasurement(toEntry(r)));
}

async function compute(
  sdb: MeasurementTxDb,
  today: IsoDate,
): Promise<{ view: EstimateView; row: ProfileRow | null }> {
  const row = await profileRow(sdb);
  const profile = row ? toProfile(row, today) : null;
  const entries = await estimateEntries(sdb);
  const r = estimateTargets({
    profile: profile && {
      sex: profile.sex,
      birthYear: profile.birthYear,
      heightCm: profile.heightCm,
      dailyActivity: profile.dailyActivity,
      trainingDay: profile.trainingDay,
      trainingDaysPerWeek: profile.trainingDaysPerWeek,
    },
    entries,
    review: row ? toReview(row.review) : null,
    today,
  });
  if (r.ok) return { view: { status: 'ok', estimate: r.value }, row };
  if (r.error === 'needsInput') {
    const missing = (r.issues ?? []).flatMap((i): ('profile' | 'weight')[] =>
      i.path === 'profile' || i.path === 'weight' ? [i.path] : [],
    );
    return { view: { status: 'needsInput', missing }, row };
  }
  // `unavailable` (outside PLAN_BOUNDS), or `invalid` when the stored age left 18–100.
  return { view: { status: 'unavailable' }, row };
}

/** The caller's current estimate (025b AC7), with its review status. */
export async function currentEstimate(sdb: MeasurementTxDb, today: IsoDate): Promise<EstimateView> {
  return (await compute(sdb, today)).view;
}

/**
 * Stores (`confirmed`) or clears the person's dietitian-review snapshot of the current estimate.
 * App session only (ADR-038): MCP never calls this. `noEstimate` when there is nothing to confirm.
 */
export async function setReview(
  sdb: MeasurementStoreDb,
  confirmed: boolean,
  today: IsoDate,
): Promise<{ ok: true; value: EstimateView } | { ok: false; error: 'noEstimate' }> {
  return sdb.transaction(async (tx) => {
    const { view, row } = await compute(tx, today);
    if (confirmed) {
      if (view.status !== 'ok' || !row) return { ok: false, error: 'noEstimate' } as const;
      await tx.own.update('estimate_profile', { review: reviewSnapshot(view.estimate) }, (t, o) =>
        o.eq(t.id, row.id),
      );
    } else if (row) {
      await tx.own.update('estimate_profile', { review: null }, (t, o) => o.eq(t.id, row.id));
    }
    return { ok: true, value: (await compute(tx, today)).view } as const;
  });
}
