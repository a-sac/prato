/**
 * Cross-person visibility (spec 012b, ADR-020 + ADR-033). `visibleFacets` is the single rule that
 * decides which facets of data about one person (the subject) another member (the viewer) may see;
 * `projectForViewer` applies it to a row through an exhaustive `FacetMap`. Pure.
 */
import { addDays, isIsoDate, type IsoDate, weekdayOf } from '../dates';
import type { Result } from '../result';

/** The six ADR-033 diet switches. */
export const DIET_CATEGORIES = [
  'plan',
  'goals',
  'logs',
  'measurements',
  'supplements',
  'training',
] as const;
export type DietCategory = (typeof DIET_CATEGORIES)[number];

export const MEASUREMENT_LEVELS = ['off', 'trend', 'full'] as const;
export type MeasurementLevel = (typeof MEASUREMENT_LEVELS)[number];

/** `'off'` for anything that is not exactly `'trend'` or `'full'` (fail closed). */
export function toMeasurementLevel(raw: unknown): MeasurementLevel {
  return raw === 'trend' || raw === 'full' ? raw : 'off';
}

/** One person's sharing prefs: what the other member of the household may see about them. */
export interface SharingPrefs {
  personalMeals: boolean;
  portions: boolean;
  plan: boolean;
  goals: boolean;
  logs: boolean;
  supplements: boolean;
  training: boolean;
  measurements: MeasurementLevel;
}

const BOOLEAN_KEYS = [
  'personalMeals',
  'portions',
  'plan',
  'goals',
  'logs',
  'supplements',
  'training',
] as const satisfies readonly (keyof SharingPrefs)[];

/** Meal names and portions shared (ADR-020); every diet category private (ADR-033). */
export const DEFAULT_SHARING: Readonly<SharingPrefs> = Object.freeze({
  personalMeals: true,
  portions: true,
  plan: false,
  goals: false,
  logs: false,
  supplements: false,
  training: false,
  measurements: 'off',
});

export const FACETS = [
  'mealName',
  'portion',
  'plan',
  'goals',
  'logs',
  'measurementsTrend',
  'measurements',
  'supplements',
  'training',
  'self',
] as const;
export type Facet = (typeof FACETS)[number];

/** The seven diet tags behind the six switches. */
export const DIET_FACETS = [
  'plan',
  'goals',
  'logs',
  'measurementsTrend',
  'measurements',
  'supplements',
  'training',
] as const satisfies readonly Facet[];

/** Strict reads of possibly un-normalized prefs: only exact `true` / exact levels open (fail closed). */
function facetOn(f: Facet, s: Readonly<Record<string, unknown>>): boolean {
  switch (f) {
    case 'mealName':
      return s.personalMeals === true;
    case 'portion':
      return s.portions === true;
    case 'measurementsTrend':
      return s.measurements === 'trend' || s.measurements === 'full';
    case 'measurements':
      return s.measurements === 'full';
    case 'self':
      return false;
    default:
      return s[f] === true;
  }
}

/** A usable person id: a non-empty string. */
function isId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0;
}

/**
 * The facets of the subject's data that the viewer may see, in `FACETS` order. `sharing` is the
 * subject's prefs. The subject sees everything; another viewer never sees `self`. Fails closed on
 * un-normalized input: only exact `true` and the exact levels open a facet, an invalid or empty id
 * is never "self", and a non-object `sharing` opens nothing.
 */
export function visibleFacets(
  viewerId: string,
  subjectId: string,
  sharing: SharingPrefs,
): readonly Facet[] {
  if (!isId(viewerId) || !isId(subjectId)) return [];
  if (viewerId === subjectId) return FACETS;
  const raw: unknown = sharing;
  if (typeof raw !== 'object' || raw === null) return [];
  const s = raw as Readonly<Record<string, unknown>>;
  return FACETS.filter((f) => facetOn(f, s));
}

/** Classifies every field of a row: a facet, or `'household'` for data always visible. */
export type FacetMap<T> = { readonly [K in keyof T]-?: Facet | 'household' };

/** A shallow copy of `row` with only the household keys and the keys whose facet is visible. */
export function projectForViewer<T extends object>(
  row: T,
  facetMap: FacetMap<T>,
  visible: readonly Facet[],
): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(row) as (keyof T)[]) {
    if (!Object.hasOwn(facetMap, key)) continue;
    const tag = facetMap[key];
    if (tag === 'household' || visible.includes(tag)) out[key] = row[key];
  }
  return out;
}

/** Two weekly means closer than this fraction of the earlier one are `stable`. */
export const TREND_DEADBAND = 0.01;

export interface Trend {
  direction: 'up' | 'down' | 'stable';
  fromWeek: IsoDate;
  toWeek: IsoDate;
}

/**
 * The direction between the means of the two latest ISO weeks (Monday start) that have data.
 * `null` with fewer than two such weeks. Invalid dates and non-finite values are ignored. The
 * result never carries a value or a date finer than a week.
 */
export function trendOf(points: readonly { date: IsoDate; value: number }[]): Trend | null {
  if (!Array.isArray(points)) return null;
  const weeks = new Map<IsoDate, { sum: number; n: number }>();
  for (const p of points as readonly unknown[]) {
    if (typeof p !== 'object' || p === null) continue;
    const { date, value } = p as { date?: unknown; value?: unknown };
    if (!isIsoDate(date) || typeof value !== 'number' || !Number.isFinite(value)) continue;
    const monday = addDays(date, -weekdayOf(date));
    const w = weeks.get(monday) ?? { sum: 0, n: 0 };
    w.sum += value;
    w.n += 1;
    weeks.set(monday, w);
  }
  const [toWeek, fromWeek] = [...weeks.keys()].sort().reverse();
  if (toWeek === undefined || fromWeek === undefined) return null;
  const a = weeks.get(fromWeek);
  const b = weeks.get(toWeek);
  if (!a || !b) return null;
  const earlier = a.sum / a.n;
  const delta = b.sum / b.n - earlier;
  const direction =
    !Number.isFinite(delta) || delta === 0 || Math.abs(delta) < TREND_DEADBAND * Math.abs(earlier)
      ? 'stable'
      : delta > 0
        ? 'up'
        : 'down';
  return { direction, fromWeek, toWeek };
}

const SHARING_KEYS = [...BOOLEAN_KEYS, 'measurements'] as const;

/**
 * Validates a partial prefs update. Unknown keys are dropped; a non-object, a known key with a
 * wrong value, or no known key at all is `INVALID_SHARING`. Never throws.
 */
export function parseSharingPatch(
  input: unknown,
): Result<Partial<SharingPrefs>, 'INVALID_SHARING'> {
  const invalid = { ok: false, error: 'INVALID_SHARING' } as const;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return invalid;
  const src = input as Record<string, unknown>;
  const out: Partial<SharingPrefs> = {};
  for (const k of SHARING_KEYS) {
    if (!Object.hasOwn(src, k)) continue;
    const v = src[k];
    if (k === 'measurements') {
      if (!(MEASUREMENT_LEVELS as readonly unknown[]).includes(v)) return invalid;
      out.measurements = v as MeasurementLevel;
    } else {
      if (typeof v !== 'boolean') return invalid;
      out[k] = v;
    }
  }
  return Object.keys(out).length === 0 ? invalid : { ok: true, value: out };
}
