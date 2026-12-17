import { FOOD_BOUNDS } from '../foods/bounds';
import { bankIdOf } from '../recipes/pool';
import type { Issue, Result } from '../result';
import { SENSITIVITIES, SENSITIVITY_LEVELS } from '../sensitivities';
import {
  AVOIDABLE_TAGS,
  CHOOSABLE_SLOTS,
  FOOD_PREFS_BOUNDS as B,
  FOOD_PREFS_VERSION,
  ONBOARDING_STATUSES,
  ONBOARDING_STEPS,
  TASTE_RATINGS,
  type FoodPrefs,
  type ValidFoodPrefs,
} from './types';

/** Closed issue codes (≤ 16 chars, ADR-017): codes and paths only, never stored text. */
export const FOOD_PREFS_ISSUE_CODES = [
  'badShape',
  'badCode',
  'badLevel',
  'badOrder',
  'badId',
  'badRef',
  'tooMany',
  'outOfBounds',
  'unknownFood',
] as const;
export type FoodPrefsIssueCode = (typeof FOOD_PREFS_ISSUE_CODES)[number];
export type FoodPrefsIssue = Issue<FoodPrefsIssueCode>;

const MAX_ISSUES = 50;
const KEYS = [
  'v',
  'sensitivities',
  'excludedFoodIds',
  'smallOkWeeklyCap',
  'avoidTags',
  'personalSlots',
  'taste',
  'onboarding',
] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

export function defaultFoodPrefs(): ValidFoodPrefs {
  const p: FoodPrefs = {
    v: FOOD_PREFS_VERSION,
    sensitivities: [],
    excludedFoodIds: [],
    smallOkWeeklyCap: null,
    avoidTags: [],
    personalSlots: null,
    taste: {},
    onboarding: { status: 'new', done: [] },
  };
  return p as ValidFoodPrefs;
}

/** A taste ref: a household recipe uuid or a well-formed `bankRef(id)`. */
export const isTasteRef = (ref: string): boolean => UUID_RE.test(ref) || bankIdOf(ref) !== null;

/** A catalog food id's shape (the catalog itself is checked by the ops' `isFood`). */
export const isFoodIdShape = (v: unknown): v is string =>
  typeof v === 'string' && FOOD_BOUNDS.idPattern.test(v);

/** Collects issues; `closed` checks an object has exactly `keys`. */
function collector() {
  const issues: FoodPrefsIssue[] = [];
  const err = (code: FoodPrefsIssueCode, path: string, params?: Record<string, number>) => {
    if (issues.length < MAX_ISSUES) issues.push(params ? { code, path, params } : { code, path });
  };
  const closed = (v: unknown, p: string, keys: readonly string[]): v is Obj => {
    if (
      !isObj(v) ||
      !keys.every((k) => has(v, k)) ||
      Object.keys(v).some((k) => !keys.includes(k))
    ) {
      err('badShape', p);
      return false;
    }
    return true;
  };
  /**
   * An array of distinct values from `list`, in `list` order (or in string order when `list` is
   * omitted, then `one` checks each value).
   */
  const ordered = (
    v: unknown,
    p: string,
    max: number,
    list: readonly string[] | null,
    one?: (x: unknown, q: string) => boolean,
  ): void => {
    if (!Array.isArray(v)) {
      err('badShape', p);
      return;
    }
    if (v.length > max) {
      err('tooMany', p, { max });
      return;
    }
    let prev: string | null = null;
    // Index loop: a hole in a sparse array is a defect (`forEach` would skip it).
    for (let i = 0; i < v.length; i += 1) {
      const q = `${p}[${String(i)}]`;
      if (!(i in v)) {
        err('badShape', q);
        continue;
      }
      const x: unknown = v[i];
      if (list ? typeof x !== 'string' || !list.includes(x) : !(one?.(x, q) ?? true)) {
        if (list) err('badCode', q);
        continue;
      }
      const s = x as string;
      const before = prev !== null && (list ? list.indexOf(prev) >= list.indexOf(s) : prev >= s);
      if (before) err('badOrder', q);
      prev = s;
    }
  };
  return { issues, err, closed, ordered };
}

/**
 * The closed shape of AC1. Total over `unknown`; one issue per defect where possible (an unknown
 * key is one `badShape` on its object). Food ids are checked for shape only: a food leaving the
 * catalog must not make a stored doc unreadable.
 */
export function validateFoodPrefs(doc: unknown): {
  readonly ok: boolean;
  readonly issues: readonly FoodPrefsIssue[];
} {
  const { issues, err, closed, ordered } = collector();
  if (!isObj(doc)) {
    err('badShape', '');
    return { ok: false, issues };
  }
  if (Object.keys(doc).some((k) => !(KEYS as readonly string[]).includes(k))) err('badShape', '');
  for (const k of KEYS) if (!has(doc, k)) err('badShape', k);

  if (has(doc, 'v') && doc.v !== FOOD_PREFS_VERSION) err('badShape', 'v');

  if (has(doc, 'sensitivities')) {
    const s = doc.sensitivities;
    if (!Array.isArray(s)) err('badShape', 'sensitivities');
    else if (s.length > SENSITIVITIES.length)
      err('tooMany', 'sensitivities', { max: SENSITIVITIES.length });
    else {
      let prev = -1;
      for (let i = 0; i < s.length; i += 1) {
        const p = `sensitivities[${String(i)}]`;
        // A hole (sparse array) is not an object: `closed` reports it as `badShape`.
        const x: unknown = i in s ? s[i] : undefined;
        if (!closed(x, p, ['id', 'level'])) continue;
        const at = SENSITIVITIES.indexOf(x.id as (typeof SENSITIVITIES)[number]);
        if (typeof x.id !== 'string' || at < 0) err('badCode', `${p}.id`);
        else if (at <= prev) err('badOrder', p);
        if (
          typeof x.level !== 'string' ||
          !(SENSITIVITY_LEVELS as readonly string[]).includes(x.level) ||
          // Lactose intolerance is not an EU allergen (ADR-035): never an allergy.
          (x.id === 'lactose' && x.level === 'allergy')
        )
          err('badLevel', `${p}.level`);
        if (at >= 0) prev = Math.max(prev, at);
      }
    }
  }

  if (has(doc, 'excludedFoodIds'))
    ordered(doc.excludedFoodIds, 'excludedFoodIds', B.maxExcludedFoods, null, (x, q) => {
      if (isFoodIdShape(x)) return true;
      err('badId', q);
      return false;
    });

  if (has(doc, 'smallOkWeeklyCap')) {
    const c = doc.smallOkWeeklyCap;
    if (c !== null) {
      if (typeof c !== 'number') err('badShape', 'smallOkWeeklyCap');
      else if (!Number.isInteger(c) || c < B.smallOkCap.min || c > B.smallOkCap.max)
        err('outOfBounds', 'smallOkWeeklyCap');
    }
  }

  if (has(doc, 'avoidTags'))
    ordered(doc.avoidTags, 'avoidTags', AVOIDABLE_TAGS.length, AVOIDABLE_TAGS);

  if (has(doc, 'personalSlots') && doc.personalSlots !== null)
    ordered(doc.personalSlots, 'personalSlots', CHOOSABLE_SLOTS.length, CHOOSABLE_SLOTS);

  if (has(doc, 'taste')) {
    const t = doc.taste;
    if (!isObj(t)) err('badShape', 'taste');
    else {
      const entries = Object.entries(t);
      const passes = entries.filter(([, r]) => r === 'pass').length;
      if (entries.length > B.maxTaste) err('tooMany', 'taste', { max: B.maxTaste });
      else if (passes > B.maxPass) err('tooMany', 'taste', { max: B.maxPass });
      else {
        // Paths stop at `taste`: a ref is user-linked data and never goes into an issue.
        if (entries.some(([ref]) => !isTasteRef(ref))) err('badRef', 'taste');
        if (entries.some(([, r]) => !(TASTE_RATINGS as readonly unknown[]).includes(r)))
          err('badCode', 'taste');
      }
    }
  }

  if (has(doc, 'onboarding') && closed(doc.onboarding, 'onboarding', ['status', 'done'])) {
    const o = doc.onboarding;
    if (!(ONBOARDING_STATUSES as readonly unknown[]).includes(o.status))
      err('badCode', 'onboarding.status');
    ordered(o.done, 'onboarding.done', ONBOARDING_STEPS.length, ONBOARDING_STEPS);
  }

  return { ok: issues.length === 0, issues };
}

/**
 * The only read path for a stored doc (ADR-056): no row (`null` / `undefined`) is the defaults;
 * anything invalid is an error, never a silent default (the server answers 500 and keeps the row).
 */
export function loadFoodPrefs(raw: unknown): Result<ValidFoodPrefs, 'invalid', FoodPrefsIssueCode> {
  if (raw === null || raw === undefined) return { ok: true, value: defaultFoodPrefs() };
  const r = validateFoodPrefs(raw);
  return r.ok
    ? { ok: true, value: raw as ValidFoodPrefs }
    : { ok: false, error: 'invalid', issues: r.issues };
}
