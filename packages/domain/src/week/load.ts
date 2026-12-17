import type { Meal, PersonId } from '../context/types';
import { addDays, isIsoDate, weekdayOf, type IsoDate } from '../dates';
import { PLAN_BOUNDS } from '../plan-rules/bounds';
import { PLANNER_BOUNDS as PB, PORTION_SCALE } from '../planner/bounds';
import { cellKey, mealCells } from '../planner/cells';
import { cooksForOf } from '../planner/leftovers';
import { personalKey } from '../planner/personal';
import {
  DIET_WHY,
  PERSONAL_SLOTS,
  RELAX_CODES,
  SHARED_WHY,
  UNFILLED_CODES,
  type MealCell,
} from '../planner/types';
import { GUEST_BOUNDS, parseGuests } from '../servings/guests';
import { BANK_REF_PREFIX, bankIdOf } from '../recipes/pool';
import { INGREDIENT_UNITS } from '../recipes/types';
import type { Issue, Result } from '../result';
import { MAX_COMPONENTS } from '../servings/bounds';
import { homeCellKey } from './guests';
import { WEEK_DOC_VERSION, type PersonWeekDoc, type WeekDoc, type WeekIssueCode } from './types';

/** Stored-doc limits (a net against corrupt or hostile `jsonb`, not product rules). */
const L = {
  id: 128,
  maxIssues: 100,
  maxServings: 21 * 12,
  maxPersonalMeals: 7 * PERSONAL_SLOTS.length,
  maxItems: 20,
  maxGaps: 20,
  maxRuleShort: 200,
  maxCooksFor: 21,
  count: 1000,
  qty: 5000,
  bucket: 100,
  gapPortions: 100,
  itemGrams: PLAN_BOUNDS.portions.max * PLAN_BOUNDS.grams.max,
} as const;

const MEALS = ['lunch', 'dinner'] as const;
const KINDS = ['shared', 'individual', 'lunchbox'] as const;
const ATTENDANCE = ['home', 'out', 'lunchbox'] as const;
const SOURCES = ['override', 'away', 'event', 'pattern', 'holiday'] as const;
const PERSONAL_FITS = ['within', 'gaps', 'unverified'] as const;
const SERVING_FITS = ['within', 'gaps', 'noSlot', 'unverified'] as const;
const PERSONAL_WHY = [...DIET_WHY, ...SHARED_WHY] as const;

type Obj = Readonly<Record<string, unknown>>;
type Loaded<T> = Result<T, 'invalid', WeekIssueCode>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

interface Linked {
  key: string;
  leftoverOf: string | null;
  cooksFor: unknown;
}

/** One fail-closed reader: every check records an issue (code + path, never stored text). */
function reader() {
  const issues: Issue<WeekIssueCode>[] = [];
  let failures = 0;
  const err = (code: WeekIssueCode, path: string): void => {
    failures += 1;
    if (issues.length < L.maxIssues) issues.push({ code, path });
  };
  /** `v` when `ok`, else records `code` at `path`. */
  function check<T>(ok: boolean, v: T, code: WeekIssueCode, path: string): T | undefined {
    if (ok) return v;
    err(code, path);
    return undefined;
  }
  const at = (p: string, k: string | number) =>
    typeof k === 'number' ? `${p}[${String(k)}]` : p === '' ? k : `${p}.${k}`;
  /** An object with exactly `req` keys plus any of `opt`. */
  function obj(v: unknown, p: string, req: readonly string[], opt: readonly string[] = []) {
    const closed =
      isObj(v) &&
      Object.keys(v).every((k) => req.includes(k) || opt.includes(k)) &&
      req.every((k) => has(v, k));
    return closed ? v : check<Obj | undefined>(false, undefined, 'badShape', p);
  }
  function arr(v: unknown, p: string, max: number): readonly unknown[] | undefined {
    if (!Array.isArray(v)) {
      err('badShape', p);
      return undefined;
    }
    return check(v.length <= max, v as readonly unknown[], 'tooMany', p);
  }
  function num(v: unknown, p: string, min: number, max: number, int = false) {
    if (typeof v !== 'number' || !Number.isFinite(v))
      return check<number | undefined>(false, undefined, 'badShape', p);
    return check(v >= min && v <= max && (!int || Number.isInteger(v)), v, 'outOfBounds', p);
  }
  const bool = (v: unknown, p: string) => check(typeof v === 'boolean', v, 'badShape', p);
  function id(v: unknown, p: string): string | undefined {
    const ok = typeof v === 'string' && v.length > 0 && v.length <= L.id && !/[\p{Cc}]/u.test(v);
    return check(ok, ok ? v : undefined, 'badId', p);
  }
  const date = (v: unknown, p: string): IsoDate | undefined =>
    check(isIsoDate(v), isIsoDate(v) ? v : undefined, 'badDate', p);
  function code<T extends string>(v: unknown, p: string, list: readonly T[]): T | undefined {
    const ok = typeof v === 'string' && (list as readonly string[]).includes(v);
    return check(ok, ok ? (v as T) : undefined, 'badCode', p);
  }
  function member(v: unknown, p: string, members: readonly PersonId[]): string | undefined {
    const s = id(v, p);
    return s === undefined ? undefined : check(members.includes(s), s, 'unknownMember', p);
  }
  /** Distinct values, each checked by `one`. */
  const set = (
    v: unknown,
    p: string,
    max: number,
    one: (x: unknown, p: string) => string | undefined,
  ) => {
    const a = arr(v, p, max);
    const seen = new Set<string>();
    a?.forEach((x, i) => {
      const s = one(x, at(p, i));
      if (s === undefined) return;
      if (seen.has(s)) err('duplicateKey', at(p, i));
      seen.add(s);
    });
    return a;
  };
  const scale = (v: unknown, p: string) =>
    check((PORTION_SCALE as readonly unknown[]).includes(v), v, 'outOfBounds', p);
  const gaps = (v: unknown, p: string) => {
    arr(v, p, L.maxGaps)?.forEach((g, i) => {
      const o = obj(g, at(p, i), ['bucket', 'portions']);
      if (!o) return;
      num(o.bucket, at(at(p, i), 'bucket'), 0, L.bucket, true);
      num(o.portions, at(at(p, i), 'portions'), 0, L.gapPortions);
    });
  };
  const failed = () => failures;
  const done = <T>(value: unknown): Loaded<T> =>
    issues.length === 0
      ? { ok: true, value: value as T }
      : { ok: false, error: 'invalid', issues: [...issues] };
  return { err, at, obj, arr, num, bool, id, date, code, member, set, scale, gaps, failed, done };
}

const WEEK_KEYS = [
  'v',
  'start',
  'seed',
  'days',
  'meals',
  'servings',
  'relaxed',
  'stats',
  'approvedBy',
  'approvedAt',
] as const;
const WEEK_OPT_KEYS = ['guests', 'leftoverRhythm', 'ahead', 'carryIn'] as const;
const CARRY_KEYS = ['key', 'date', 'meal', 'eaters', 'recipeId'] as const;
const GUEST_ENTRY_KEYS = ['date', 'meal', 'adults', 'children', 'scale', 'label'] as const;
const DAY_KEYS = ['date', 'weekday', 'holiday', 'away', 'meals'] as const;
const MEAL_CTX_KEYS = ['attendance', 'diners', 'lunchboxes', 'out', 'cook', 'minutes', 'quick'];
const PLANNED_KEYS = [
  'key',
  'date',
  'meal',
  'kind',
  'eaters',
  'cook',
  'minutes',
  'recipeId',
  'leftoverOf',
  'cooksFor',
  'why',
];

/**
 * A stored household week (untrusted `jsonb`) checked against the current members (ADR-056
 * pattern, ADR-067): closed schema, a Monday `start`, seven resolved days, exactly one 030 cell per
 * `mealCells(days)` entry (same key, date, meal, kind, eaters, cook and minutes), codes from the
 * const tuples, member ids from `memberIds` only, and every `cooksFor` equal to `cooksForOf(meals)`
 * (032c; a pre-032 doc holds `[key]` everywhere and no leftovers, so it still loads). Never throws;
 * never repairs.
 */
export function loadWeekDoc(raw: unknown, memberIds: readonly PersonId[]): Loaded<WeekDoc> {
  const r = reader();
  const root = r.obj(raw, '', WEEK_KEYS, WEEK_OPT_KEYS);
  if (!root) return r.done(raw);
  if (root.v !== WEEK_DOC_VERSION) r.err('badVersion', 'v');
  const start = r.date(root.start, 'start');
  const startOk = start !== undefined && weekdayOf(start) === 0;
  if (start !== undefined && !startOk) r.err('badDate', 'start');
  r.num(root.seed, 'seed', PB.seed.min, PB.seed.max, true);

  let daysOk = startOk;
  const days = r.arr(root.days, 'days', PB.days);
  if (days?.length !== PB.days) {
    if (days) r.err('badShape', 'days');
    daysOk = false;
  }
  days?.forEach((d, i) => {
    const p = r.at('days', i);
    const before = r.failed();
    const day = r.obj(d, p, DAY_KEYS);
    if (day) {
      const dt = r.date(day.date, r.at(p, 'date'));
      if (dt !== undefined && start !== undefined && dt !== addDays(start, i))
        r.err('badDate', r.at(p, 'date'));
      if (dt !== undefined && day.weekday !== weekdayOf(dt)) r.err('badShape', r.at(p, 'weekday'));
      r.bool(day.holiday, r.at(p, 'holiday'));
      r.bool(day.away, r.at(p, 'away'));
      const meals = r.obj(day.meals, r.at(p, 'meals'), MEALS);
      if (meals)
        for (const meal of MEALS)
          mealContext(r, meals[meal], r.at(r.at(p, 'meals'), meal), meal, memberIds);
    }
    if (r.failed() > before) daysOk = false;
  });

  const cells: readonly MealCell[] | undefined = daysOk
    ? mealCells(root.days as WeekDoc['days'])
    : undefined;
  const keys = new Set(cells?.map((c) => c.key) ?? []);
  // 032e: the week before's cooks (carried-in roots) and next week's meals ahead, both optional.
  const carryKeys = has(root, 'carryIn')
    ? carryIn(r, root.carryIn, start, keys, memberIds)
    : new Set<string>();
  const aheadRaw = has(root, 'ahead')
    ? r.arr(root.ahead, 'ahead', PB.days * 2 * (1 + PB.maxEaters))
    : [];
  const aheadKeys = new Set(
    (aheadRaw ?? []).flatMap((m) => (isObj(m) && typeof m.key === 'string' ? [m.key] : [])),
  );
  const meals = r.arr(root.meals, 'meals', PB.days * 2 * (1 + PB.maxEaters));
  if (meals && cells && meals.length !== cells.length) r.err('badKey', 'meals');
  meals?.forEach((m, i) => {
    const p = r.at('meals', i);
    const o = r.obj(m, p, PLANNED_KEYS, ['unfilled']);
    if (!o) return;
    const cell = cells?.[i];
    if (cells && !cell) return;
    const field = (k: string) => r.at(p, k);
    r.id(o.key, field('key'));
    r.date(o.date, field('date'));
    r.code(o.meal, field('meal'), MEALS);
    r.code(o.kind, field('kind'), KINDS);
    r.arr(o.eaters, field('eaters'), PB.maxEaters)?.forEach((x, j) =>
      r.member(x, r.at(field('eaters'), j), memberIds),
    );
    if (o.cook !== null) r.member(o.cook, field('cook'), memberIds);
    r.num(o.minutes, field('minutes'), PB.minutes.min, PB.minutes.max, true);
    if (
      cell &&
      (o.key !== cell.key ||
        o.date !== cell.date ||
        o.meal !== cell.meal ||
        o.kind !== cell.kind ||
        o.cook !== cell.cook ||
        o.minutes !== cell.minutes ||
        JSON.stringify(o.eaters) !== JSON.stringify(cell.eaters))
    )
      r.err('badKey', field('key'));
    if (o.recipeId !== null) {
      const rid = r.id(o.recipeId, field('recipeId'));
      // 027d AC4: a bank ref is well formed and only ever on a shared cell.
      if (
        rid?.startsWith(BANK_REF_PREFIX) === true &&
        (bankIdOf(rid) === null || o.kind !== 'shared')
      )
        r.err('badId', field('recipeId'));
    }
    const cellRef = (v: unknown, path: string, also: ReadonlySet<string>) => {
      const s = r.id(v, path);
      if (s !== undefined && cells && !keys.has(s) && !also.has(s)) {
        r.err('badKey', path);
        return;
      }
      return s;
    };
    // A leftover's source is a cell of the week or (032e) a carried-in cook of the week before.
    if (o.leftoverOf !== null) {
      if (cellRef(o.leftoverOf, field('leftoverOf'), carryKeys) === o.key)
        r.err('badKey', field('leftoverOf'));
    }
    // A cook covers cells of the week and (032e) meals ahead.
    r.set(o.cooksFor, field('cooksFor'), L.maxCooksFor, (x, path) => cellRef(x, path, aheadKeys));
    r.set(o.why, field('why'), SHARED_WHY.length, (x, path) => r.code(x, path, SHARED_WHY));
    if (has(o, 'unfilled')) r.code(o.unfilled, field('unfilled'), UNFILLED_CODES);
    if ((o.recipeId === null) !== has(o, 'unfilled')) r.err('badShape', field('unfilled'));
  });

  aheadRaw?.forEach((m, i) => {
    aheadMeal(r, m, r.at('ahead', i), start, keys, memberIds);
  });
  {
    const seenAhead = new Set<unknown>();
    aheadRaw?.forEach((m, i) => {
      const k = isObj(m) ? m.key : undefined;
      if (seenAhead.has(k)) r.err('duplicateKey', r.at(r.at('ahead', i), 'key'));
      seenAhead.add(k);
    });
  }

  // 032c: `cooksFor` is derived, never trusted. Judged once every meal's own shape passed (032e:
  // over the week's meals and the meals ahead, which a cook of the week covers too).
  if (meals && r.failed() === 0) {
    const linked = [...(meals as readonly Linked[]), ...((aheadRaw ?? []) as readonly Linked[])];
    const want = cooksForOf(linked);
    linked.forEach((m, i) => {
      if (JSON.stringify(m.cooksFor) !== JSON.stringify(want[i]))
        r.err(
          'badKey',
          i < meals.length
            ? r.at(r.at('meals', i), 'cooksFor')
            : r.at(r.at('ahead', i - meals.length), 'cooksFor'),
        );
    });
  }

  const eatersOf = new Map<unknown, readonly unknown[]>(
    [...(meals ?? []), ...(aheadRaw ?? [])].flatMap((m) =>
      isObj(m) && Array.isArray(m.eaters) ? [[m.key, m.eaters as readonly unknown[]]] : [],
    ),
  );
  const served = new Set<string>();
  r.arr(root.servings, 'servings', L.maxServings)?.forEach((s, i) => {
    const p = r.at('servings', i);
    const o = r.obj(s, p, ['mealKey', 'memberId', 'scale', 'components']);
    if (!o) return;
    const key = r.id(o.mealKey, r.at(p, 'mealKey'));
    const who = r.member(o.memberId, r.at(p, 'memberId'), memberIds);
    if (key !== undefined && !eatersOf.get(key)?.includes(o.memberId))
      r.err('badKey', r.at(p, 'mealKey'));
    if (key !== undefined && who !== undefined) {
      const pair = JSON.stringify([key, who]);
      if (served.has(pair)) r.err('duplicateKey', p);
      served.add(pair);
    }
    r.scale(o.scale, r.at(p, 'scale'));
    r.arr(o.components, r.at(p, 'components'), MAX_COMPONENTS)?.forEach((c, j) => {
      const cp = r.at(r.at(p, 'components'), j);
      const co = r.obj(c, cp, ['foodId', 'qty', 'unit']);
      if (!co) return;
      r.id(co.foodId, r.at(cp, 'foodId'));
      r.num(co.qty, r.at(cp, 'qty'), Number.MIN_VALUE, L.qty);
      r.code(co.unit, r.at(cp, 'unit'), INGREDIENT_UNITS);
    });
  });

  if (has(root, 'guests')) guestEntries(r, root.guests, start, root.meals);
  // 032c snapshot: optional (pre-032c docs use the current rhythm), closed and in bounds.
  if (has(root, 'leftoverRhythm')) {
    const lr = r.obj(root.leftoverRhythm, 'leftoverRhythm', ['fridgeDays', 'useFreezer']);
    if (lr) {
      r.num(lr.fridgeDays, 'leftoverRhythm.fridgeDays', PB.fridgeDays.min, PB.fridgeDays.max, true);
      r.bool(lr.useFreezer, 'leftoverRhythm.useFreezer');
    }
  }
  r.set(root.relaxed, 'relaxed', RELAX_CODES.length, (x, p) => r.code(x, p, RELAX_CODES));
  const stats = r.obj(root.stats, 'stats', ['cells', 'filled', 'known', 'newDistinct']);
  if (stats)
    for (const k of ['cells', 'filled', 'known', 'newDistinct'])
      r.num(stats[k], r.at('stats', k), 0, L.count, true);
  r.set(root.approvedBy, 'approvedBy', PB.maxEaters, (x, p) => r.member(x, p, memberIds));
  if (root.approvedAt !== null) r.date(root.approvedAt, 'approvedAt');
  return r.done<WeekDoc>(raw);
}

/**
 * Optional `carryIn` (032e): closed entries with distinct keys that are not cells of the week,
 * dated in the 7 days before `start`, with one or two current members and a recipe id that is not
 * a bank ref; `aheadEaters`, when present, a set of current members. Returns the keys.
 */
function carryIn(
  r: ReturnType<typeof reader>,
  v: unknown,
  start: IsoDate | undefined,
  cellKeys: ReadonlySet<string>,
  memberIds: readonly PersonId[],
): Set<string> {
  const out = new Set<string>();
  r.arr(v, 'carryIn', PB.maxCarryIn)?.forEach((c, i) => {
    const p = r.at('carryIn', i);
    const o = r.obj(c, p, CARRY_KEYS, ['aheadEaters']);
    if (!o) return;
    const key = r.id(o.key, r.at(p, 'key'));
    if (key !== undefined) {
      if (out.has(key) || cellKeys.has(key)) r.err('duplicateKey', r.at(p, 'key'));
      out.add(key);
    }
    const date = r.date(o.date, r.at(p, 'date'));
    if (date !== undefined && start !== undefined && (date < addDays(start, -7) || date >= start))
      r.err('badDate', r.at(p, 'date'));
    r.code(o.meal, r.at(p, 'meal'), MEALS);
    const eaters = r.arr(o.eaters, r.at(p, 'eaters'), PB.maxEaters);
    if (eaters?.length === 0) r.err('badShape', r.at(p, 'eaters'));
    eaters?.forEach((x, j) => r.member(x, r.at(r.at(p, 'eaters'), j), memberIds));
    if (has(o, 'aheadEaters'))
      r.set(o.aheadEaters, r.at(p, 'aheadEaters'), PB.maxEaters, (x, q) =>
        r.member(x, q, memberIds),
      );
    const rid = r.id(o.recipeId, r.at(p, 'recipeId'));
    if (rid?.startsWith(BANK_REF_PREFIX) === true) r.err('badId', r.at(p, 'recipeId'));
  });
  return out;
}

/**
 * One meal ahead (032e): a closed planned meal on one of next week's cells (its key is
 * `cellKey(date, meal, kind, member)`, dated `start + 7` to `start + 13`), a leftover of a cell of
 * the week with a recipe that is not a bank ref; `cooksFor` is checked with the week's.
 */
function aheadMeal(
  r: ReturnType<typeof reader>,
  m: unknown,
  p: string,
  start: IsoDate | undefined,
  weekKeys: ReadonlySet<string>,
  memberIds: readonly PersonId[],
): void {
  const o = r.obj(m, p, PLANNED_KEYS);
  if (!o) return;
  const field = (k: string) => r.at(p, k);
  const key = r.id(o.key, field('key'));
  const date = r.date(o.date, field('date'));
  const meal = r.code(o.meal, field('meal'), MEALS);
  const kind = r.code(o.kind, field('kind'), KINDS);
  const eaters = r.arr(o.eaters, field('eaters'), PB.maxEaters);
  eaters?.forEach((x, j) => r.member(x, r.at(field('eaters'), j), memberIds));
  if (o.cook !== null) r.member(o.cook, field('cook'), memberIds);
  r.num(o.minutes, field('minutes'), PB.minutes.min, PB.minutes.max, true);
  if (date !== undefined && start !== undefined) {
    if (date < addDays(start, PB.days) || date > addDays(start, 2 * PB.days - 1))
      r.err('badDate', field('date'));
  }
  const one = eaters?.length === 1 ? eaters[0] : undefined;
  const shapeOk =
    eaters !== undefined &&
    eaters.length > 0 &&
    (kind === 'shared' ? eaters.length >= 2 : eaters.length === 1) &&
    (kind !== 'lunchbox' || meal === 'lunch');
  if (
    key === undefined ||
    date === undefined ||
    meal === undefined ||
    kind === undefined ||
    !shapeOk ||
    key !== cellKey(date, meal, kind, kind === 'shared' ? null : (one as string))
  )
    r.err('badKey', field('key'));
  const rid = o.recipeId === null ? undefined : r.id(o.recipeId, field('recipeId'));
  if (o.recipeId === null || rid?.startsWith(BANK_REF_PREFIX) === true)
    r.err('badId', field('recipeId'));
  const lo = o.leftoverOf === null ? undefined : r.id(o.leftoverOf, field('leftoverOf'));
  if (lo === undefined || !weekKeys.has(lo)) r.err('badKey', field('leftoverOf'));
  r.set(o.cooksFor, field('cooksFor'), L.maxCooksFor, (x, path) => r.id(x, path));
  r.set(o.why, field('why'), SHARED_WHY.length, (x, path) => r.code(x, path, SHARED_WHY));
}

/** Optional `guests` (036 AC5): closed entries, unique per meal, each with a home cell. */
function guestEntries(
  r: ReturnType<typeof reader>,
  v: unknown,
  start: IsoDate | undefined,
  meals: unknown,
): void {
  const list = r.arr(v, 'guests', GUEST_BOUNDS.maxEntries);
  const cells = Array.isArray(meals)
    ? meals.filter(isObj).map((m) => ({
        key: String(m.key),
        date: String(m.date),
        meal: m.meal as Meal,
        kind: m.kind as 'shared' | 'individual' | 'lunchbox',
      }))
    : [];
  const seen = new Set<string>();
  list?.forEach((g, i) => {
    const p = r.at('guests', i);
    const o = r.obj(g, p, GUEST_ENTRY_KEYS);
    if (!o) return;
    const date = r.date(o.date, r.at(p, 'date'));
    const meal = r.code(o.meal, r.at(p, 'meal'), MEALS);
    if (date !== undefined && start !== undefined && (date < start || date > addDays(start, 6)))
      r.err('badDate', r.at(p, 'date'));
    const parsed = parseGuests({
      adults: o.adults,
      children: o.children,
      scale: o.scale,
      label: o.label,
    });
    if (!parsed.ok) {
      const code = parsed.issues?.[0]?.code;
      r.err(code === 'badShape' || code === 'badText' ? 'badShape' : 'outOfBounds', p);
    } else if (parsed.value === null) r.err('outOfBounds', p);
    else if (parsed.value.label !== o.label) r.err('badShape', r.at(p, 'label'));
    if (date === undefined || meal === undefined) return;
    const pair = `${date}|${meal}`;
    if (seen.has(pair)) r.err('duplicateKey', p);
    seen.add(pair);
    if (Array.isArray(meals) && homeCellKey(cells, date, meal) === null) r.err('badKey', p);
  });
}

function mealContext(
  r: ReturnType<typeof reader>,
  v: unknown,
  p: string,
  meal: (typeof MEALS)[number],
  memberIds: readonly PersonId[],
): void {
  const m = r.obj(v, p, MEAL_CTX_KEYS);
  if (!m) return;
  const att = r.at(p, 'attendance');
  if (!isObj(m.attendance)) r.err('badShape', att);
  else
    for (const [k, a] of Object.entries(m.attendance)) {
      if (!memberIds.includes(k)) r.err('unknownMember', att);
      const o = r.obj(a, att, ['value', 'source'], ['eventId']);
      if (!o) continue;
      r.code(o.value, att, ATTENDANCE);
      r.code(o.source, att, SOURCES);
      if (has(o, 'eventId')) r.id(o.eventId, att);
    }
  const seen = new Set<unknown>();
  for (const list of ['diners', 'lunchboxes', 'out'] as const)
    r.arr(m[list], r.at(p, list), PB.maxEaters)?.forEach((x, j) => {
      const xp = r.at(r.at(p, list), j);
      if (seen.has(x)) r.err('duplicateKey', xp);
      seen.add(x);
      r.member(x, xp, memberIds);
    });
  if (meal === 'dinner' && Array.isArray(m.lunchboxes) && m.lunchboxes.length > 0)
    r.err('badShape', r.at(p, 'lunchboxes'));
  if (m.cook !== null) r.member(m.cook, r.at(p, 'cook'), memberIds);
  r.num(m.minutes, r.at(p, 'minutes'), PB.minutes.min, PB.minutes.max, true);
  r.bool(m.quick, r.at(p, 'quick'));
}

const PERSON_MEAL_KEYS = [
  'key',
  'date',
  'slot',
  'recipeId',
  'scale',
  'items',
  'gaps',
  'fit',
  'why',
];

/**
 * A stored person week (untrusted `jsonb`) for `memberId` in the week of `start` (ADR-067):
 * closed schema; personal meal keys are `personalKey(date, slot, memberId)` inside the week;
 * private serving keys are cell keys of that week that are shared or name `memberId`; codes come
 * from the const tuples; an optional boolean `eatsLeftovers` (032c snapshot) and optional own
 * relaxation codes `relaxed` (028e2). Never throws; never repairs.
 */
export function loadPersonWeekDoc(
  raw: unknown,
  memberId: PersonId,
  start: IsoDate,
): Loaded<PersonWeekDoc> {
  const r = reader();
  const root = r.obj(
    raw,
    '',
    ['v', 'meals', 'servings', 'ruleShort'],
    ['eatsLeftovers', 'relaxed'],
  );
  if (!root) return r.done(raw);
  if (root.v !== WEEK_DOC_VERSION) r.err('badVersion', 'v');
  if (has(root, 'eatsLeftovers')) r.bool(root.eatsLeftovers, 'eatsLeftovers');
  if (has(root, 'relaxed'))
    r.set(root.relaxed, 'relaxed', RELAX_CODES.length, (x, p) => r.code(x, p, RELAX_CODES));
  const inWeek = (d: unknown, p: string, last = 6) => {
    const s = r.date(d, p);
    if (s !== undefined && (s < start || s > addDays(start, last))) {
      r.err('badDate', p);
      return;
    }
    return s;
  };
  const keys = new Set<unknown>();
  r.arr(root.meals, 'meals', L.maxPersonalMeals)?.forEach((m, i) => {
    const p = r.at('meals', i);
    const o = r.obj(m, p, PERSON_MEAL_KEYS, ['unfilled']);
    if (!o) return;
    const date = inWeek(o.date, r.at(p, 'date'));
    const slot = r.code(o.slot, r.at(p, 'slot'), PERSONAL_SLOTS);
    if (date === undefined || slot === undefined || o.key !== personalKey(date, slot, memberId))
      r.err('badKey', r.at(p, 'key'));
    if (keys.has(o.key)) r.err('duplicateKey', r.at(p, 'key'));
    keys.add(o.key);
    if (o.recipeId !== null) {
      const rid = r.id(o.recipeId, r.at(p, 'recipeId'));
      // 027d AC4: a person's own meals never hold a bank ref.
      if (rid?.startsWith(BANK_REF_PREFIX) === true) r.err('badId', r.at(p, 'recipeId'));
    }
    r.scale(o.scale, r.at(p, 'scale'));
    r.arr(o.items, r.at(p, 'items'), L.maxItems)?.forEach((x, j) => {
      const ip = r.at(r.at(p, 'items'), j);
      const it = r.obj(x, ip, ['groupId', 'equivalent', 'foodId', 'portions', 'grams']);
      if (!it) return;
      r.id(it.groupId, r.at(ip, 'groupId'));
      r.num(it.equivalent, r.at(ip, 'equivalent'), 0, L.count, true);
      if (it.foodId !== null) r.id(it.foodId, r.at(ip, 'foodId'));
      r.num(it.portions, r.at(ip, 'portions'), 0, PLAN_BOUNDS.portions.max);
      r.num(it.grams, r.at(ip, 'grams'), 0, L.itemGrams);
    });
    r.gaps(o.gaps, r.at(p, 'gaps'));
    if (o.fit !== null) r.code(o.fit, r.at(p, 'fit'), PERSONAL_FITS);
    r.set(o.why, r.at(p, 'why'), PERSONAL_WHY.length, (x, wp) => r.code(x, wp, PERSONAL_WHY));
    if (has(o, 'unfilled')) r.code(o.unfilled, r.at(p, 'unfilled'), ['noEligibleRecipe'] as const);
  });

  const servingKeys = new Set<unknown>();
  r.arr(root.servings, 'servings', PB.days * 2 * (1 + PB.maxEaters))?.forEach((s, i) => {
    const p = r.at('servings', i);
    const o = r.obj(s, p, ['key', 'scale', 'gaps', 'fit', 'why']);
    if (!o) return;
    const [d, meal, kind, who, ...rest] = typeof o.key === 'string' ? o.key.split(':') : [];
    // 032e: a serving may key a meal ahead (next week's cell a cook of this week covers).
    const date = d === undefined ? undefined : inWeek(d, r.at(p, 'key'), 2 * PB.days - 1);
    const okKind = (KINDS as readonly unknown[]).includes(kind)
      ? (kind as (typeof KINDS)[number])
      : null;
    const okMeal = (MEALS as readonly unknown[]).includes(meal)
      ? (meal as (typeof MEALS)[number])
      : null;
    if (
      date === undefined ||
      okKind === null ||
      okMeal === null ||
      rest.length > 0 ||
      (okKind === 'lunchbox' && okMeal !== 'lunch') ||
      o.key !== cellKey(date, okMeal, okKind, okKind === 'shared' ? null : memberId) ||
      (okKind === 'shared') !== (who === 'all')
    )
      r.err('badKey', r.at(p, 'key'));
    if (servingKeys.has(o.key)) r.err('duplicateKey', r.at(p, 'key'));
    servingKeys.add(o.key);
    r.scale(o.scale, r.at(p, 'scale'));
    r.gaps(o.gaps, r.at(p, 'gaps'));
    r.code(o.fit, r.at(p, 'fit'), SERVING_FITS);
    r.set(o.why, r.at(p, 'why'), DIET_WHY.length, (x, wp) => r.code(x, wp, DIET_WHY));
  });
  r.set(root.ruleShort, 'ruleShort', L.maxRuleShort, (x, p) => r.id(x, p));
  return r.done<PersonWeekDoc>(raw);
}
