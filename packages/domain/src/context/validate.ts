import { daysBetween, isIsoDate } from '../dates';
import type { Issue } from '../result';
import { isPlainText } from '../text';
import { CONTEXT_BOUNDS as B } from './bounds';
import { EQUIPMENT, NOVELTY_LEVELS } from './types';

export const CONTEXT_ISSUE_CODES = [
  'badDate',
  'outOfBounds',
  'badStep',
  'notFinite',
  'badShape',
  'unknownMember',
  'unknownEquipment',
  'duplicateId',
  'duplicateEntry',
  'rangeOrder',
  'rangeTooLong',
  'lunchboxNotLunch',
  'emptyBatchDays',
  'needsFreezer',
  'tooMany',
  'blank',
  'tooLong',
  'badId',
  'badBudget',
  'unknownStore',
] as const;
export type ContextIssueCode = (typeof CONTEXT_ISSUE_CODES)[number];
export type ContextIssue = Issue<ContextIssueCode>;
export type Issues = ContextIssue[];
export type Rec = Record<string, unknown>;

const MEALS = ['lunch', 'dinner'] as const;
const ATT = ['home', 'out', 'lunchbox'] as const;
const KINDS = ['everyMeal', 'cookOnceEatTwice', 'everyFewDays', 'batch'] as const;
const ID_RE = new RegExp(`^[A-Za-z0-9_-]{1,${String(B.id.max)}}$`);

export const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const get = (o: Rec, k: string): unknown => (has(o, k) ? o[k] : undefined);
export const join = (p: string, k: string | number): string =>
  typeof k === 'number' ? `${p}[${String(k)}]` : p === '' ? k : `${p}.${k}`;

export function add(
  issues: Issues,
  code: ContextIssueCode,
  path: string,
  params?: Record<string, number>,
): void {
  issues.push(params ? { code, path, params } : { code, path });
}

type Spec = Record<string, { opt?: true; check: (v: unknown, p: string) => void }>;

/** Exact key set: unknown keys and missing required keys are `badShape`; present keys are checked. */
export function fields(o: Rec, path: string, issues: Issues, spec: Spec): void {
  // One issue per object, however many unknown keys it has (bounded responses, spec 029b AC9).
  if (Object.keys(o).some((k) => !has(spec, k))) add(issues, 'badShape', path);
  for (const [k, s] of Object.entries(spec)) {
    const v = get(o, k);
    if (v === undefined) {
      if (!s.opt) add(issues, 'badShape', join(path, k));
    } else s.check(v, join(path, k));
  }
}

function checkNum(v: unknown, p: string, issues: Issues): number | undefined {
  if (typeof v !== 'number') add(issues, 'badShape', p);
  else if (!Number.isFinite(v)) add(issues, 'notFinite', p);
  else return v;
  return undefined;
}

export function checkMinutes(v: unknown, p: string, issues: Issues): number | undefined {
  const n = checkNum(v, p, issues);
  if (n === undefined) return undefined;
  if (n < B.minutes.min || n > B.minutes.max)
    add(issues, 'outOfBounds', p, { min: B.minutes.min, max: B.minutes.max });
  else if (n % B.minutes.step !== 0) add(issues, 'badStep', p, { step: B.minutes.step });
  else return n;
  return undefined;
}

export function checkInt(
  v: unknown,
  p: string,
  issues: Issues,
  min: number,
  max: number,
): number | undefined {
  const n = checkNum(v, p, issues);
  if (n === undefined) return undefined;
  if (!Number.isInteger(n) || n < min || n > max) add(issues, 'outOfBounds', p, { min, max });
  else return n;
  return undefined;
}

export function checkEnum<T extends string>(
  v: unknown,
  p: string,
  issues: Issues,
  list: readonly T[],
): T | undefined {
  if (typeof v === 'string' && (list as readonly string[]).includes(v)) return v as T;
  add(issues, 'badShape', p);
  return undefined;
}

export const checkMeal = (v: unknown, p: string, i: Issues) => checkEnum(v, p, i, MEALS);

export function checkAtt(v: unknown, p: string, issues: Issues, meal: string | undefined) {
  const a = checkEnum(v, p, issues, ATT);
  if (a === 'lunchbox' && meal === 'dinner') add(issues, 'lunchboxNotLunch', p);
  return a;
}

export function checkBool(v: unknown, p: string, issues: Issues): boolean | undefined {
  if (typeof v === 'boolean') return v;
  add(issues, 'badShape', p);
  return undefined;
}

export function checkDate(v: unknown, p: string, issues: Issues): string | undefined {
  if (isIsoDate(v)) return v;
  add(issues, 'badDate', p);
  return undefined;
}

/** `from ≤ to` and, when `cap`, a span of at most 62 days inclusive. Reports on `<path>.<toKey>`. */
export function checkRange(
  from: string | undefined,
  to: string | undefined,
  p: string,
  issues: Issues,
  cap: boolean,
): void {
  if (from === undefined || to === undefined) return;
  const n = daysBetween(from, to);
  if (n < 0) add(issues, 'rangeOrder', p);
  else if (cap && n > B.maxRangeDays - 1) add(issues, 'rangeTooLong', p, { max: B.maxRangeDays });
}

export function checkId(v: unknown, p: string, issues: Issues): string | undefined {
  if (typeof v === 'string' && ID_RE.test(v)) return v;
  add(issues, 'badId', p);
  return undefined;
}

export function checkBudget(v: unknown, p: string, issues: Issues): number | undefined {
  const { min, max } = B.budgetCents;
  if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) return v;
  add(issues, 'badBudget', p, { min, max });
  return undefined;
}

export function checkLabel(v: unknown, p: string, issues: Issues): void {
  if (typeof v !== 'string') {
    add(issues, 'badShape', p);
    return;
  }
  if (!isPlainText(v)) {
    add(issues, 'badShape', p);
    return;
  }
  const t = v.trim();
  if (t.length < B.label.min) add(issues, 'blank', p);
  else if (t !== v) add(issues, 'badShape', p);
  else if (v.length > B.label.max) add(issues, 'tooLong', p, { max: B.label.max });
}

export function checkMember(
  v: unknown,
  p: string,
  issues: Issues,
  memberIds: readonly string[],
): string | undefined {
  if (typeof v === 'string' && memberIds.includes(v)) return v;
  add(issues, 'unknownMember', p);
  return undefined;
}

function list(
  v: unknown,
  p: string,
  issues: Issues,
  cap: number | undefined,
  fn: (item: unknown, ip: string, i: number) => void,
): void {
  if (!Array.isArray(v)) {
    add(issues, 'badShape', p);
    return;
  }
  if (cap !== undefined && v.length > cap) {
    add(issues, 'tooMany', p, { max: cap });
    return; // over-cap lists are not validated item by item
  }
  v.forEach((item, i) => {
    fn(item, join(p, i), i);
  });
}

function checkEquipment(v: unknown, p: string, issues: Issues): readonly string[] | undefined {
  if (!Array.isArray(v)) {
    add(issues, 'badShape', p);
    return;
  }
  const seen = new Set<unknown>();
  list(v, p, issues, undefined, (item, ip) => {
    if (typeof item !== 'string') add(issues, 'badShape', ip);
    else if (!(EQUIPMENT as readonly string[]).includes(item)) add(issues, 'unknownEquipment', ip);
    else if (seen.has(item)) add(issues, 'duplicateEntry', ip);
    seen.add(item);
  });
  return v.filter((x): x is string => typeof x === 'string');
}

/** `hasFreezer` undefined skips the `needsFreezer` cross-check (ops validate it on the result). */
export function checkRhythm(
  v: unknown,
  p: string,
  issues: Issues,
  hasFreezer: boolean | undefined,
): void {
  if (!isRec(v)) {
    add(issues, 'badShape', p);
    return;
  }
  let kind: string | undefined;
  let batchLen: number | undefined;
  fields(v, p, issues, {
    kind: { check: (x, q) => void (kind = checkEnum(x, q, issues, KINDS)) },
    batchDays: {
      check: (x, q) => {
        const seen = new Set<number>();
        batchLen = Array.isArray(x) ? x.length : undefined;
        list(x, q, issues, B.batchDays.max, (d, dp) => {
          const n = checkInt(d, dp, issues, 0, 6);
          if (n === undefined) return;
          if (seen.has(n)) add(issues, 'duplicateEntry', dp);
          seen.add(n);
        });
      },
    },
    fridgeDays: {
      check: (x, q) => void checkInt(x, q, issues, B.fridgeDays.min, B.fridgeDays.max),
    },
    useFreezer: {
      check: (x, q) => {
        if (checkBool(x, q, issues) === true && hasFreezer === false)
          add(issues, 'needsFreezer', q);
      },
    },
  });
  if (kind === 'batch' && batchLen === 0) add(issues, 'emptyBatchDays', join(p, 'batchDays'));
}

export function checkCapacity(
  v: unknown,
  p: string,
  issues: Issues,
  memberIds: readonly string[],
): void {
  if (!isRec(v)) {
    add(issues, 'badShape', p);
    return;
  }
  fields(v, p, issues, {
    cook: {
      check: (x, q) => {
        if (x !== 'either') checkMember(x, q, issues, memberIds);
      },
    },
    minutes: { check: (x, q) => void checkMinutes(x, q, issues) },
  });
}

/** Household `holiday`/`away` mode; `requireId` false for the create form of an op. */
export function checkHouseholdMode(
  v: unknown,
  p: string,
  issues: Issues,
  requireId: boolean,
): string | undefined {
  if (!isRec(v)) {
    add(issues, 'badShape', p);
    return;
  }
  let id: string | undefined;
  let from: string | undefined;
  let to: string | undefined;
  fields(v, p, issues, {
    id: {
      ...(requireId ? {} : { opt: true as const }),
      check: (x, q) => void (id = checkId(x, q, issues)),
    },
    kind: { check: (x, q) => void checkEnum(x, q, issues, ['holiday', 'away'] as const) },
    from: { check: (x, q) => void (from = checkDate(x, q, issues)) },
    to: { check: (x, q) => void (to = checkDate(x, q, issues)) },
  });
  checkRange(from, to, join(p, 'to'), issues, true);
  return id;
}

export function checkEvent(
  v: unknown,
  p: string,
  issues: Issues,
  memberIds: readonly string[],
  requireId: boolean,
): string | undefined {
  if (!isRec(v)) {
    add(issues, 'badShape', p);
    return;
  }
  let id: string | undefined;
  let anchor: string | undefined;
  let until: string | undefined;
  const effect = get(v, 'effect');
  fields(v, p, issues, {
    id: {
      ...(requireId ? {} : { opt: true as const }),
      check: (x, q) => void (id = checkId(x, q, issues)),
    },
    label: {
      check: (x, q) => {
        checkLabel(x, q, issues);
      },
    },
    anchor: { check: (x, q) => void (anchor = checkDate(x, q, issues)) },
    every: {
      check: (x, q) => {
        const n = checkNum(x, q, issues);
        if (n !== undefined && n !== 1 && n !== 2)
          add(issues, 'outOfBounds', q, { min: 1, max: 2 });
      },
    },
    until: { opt: true, check: (x, q) => void (until = checkDate(x, q, issues)) },
    meal: { check: (x, q) => void checkMeal(x, q, issues) },
    members: {
      check: (x, q) => {
        if (!Array.isArray(x)) {
          add(issues, 'badShape', q);
          return;
        }
        if (x.length === 0) add(issues, 'badShape', q);
        const seen = new Set<unknown>();
        // More entries than members must repeat or be unknown: one issue, not one per item.
        list(x, q, issues, memberIds.length, (m, mp) => {
          checkMember(m, mp, issues, memberIds);
          if (seen.has(m)) add(issues, 'duplicateEntry', mp);
          seen.add(m);
        });
      },
    },
    effect: { check: (x, q) => void checkEnum(x, q, issues, ['out', 'busy'] as const) },
    minutes: {
      opt: true,
      check: (x, q) => {
        if (effect === 'out') add(issues, 'badShape', q);
        else checkMinutes(x, q, issues);
      },
    },
  });
  if (effect === 'busy' && get(v, 'minutes') === undefined)
    add(issues, 'badShape', join(p, 'minutes'));
  checkRange(anchor, until, join(p, 'until'), issues, false);
  return id;
}

export function checkPrivateMode(
  v: unknown,
  p: string,
  issues: Issues,
  requireId: boolean,
): string | undefined {
  if (!isRec(v)) {
    add(issues, 'badShape', p);
    return;
  }
  const kind = get(v, 'kind');
  let id: string | undefined;
  const idSpec = {
    id: {
      ...(requireId ? {} : { opt: true as const }),
      check: (x: unknown, q: string) => void (id = checkId(x, q, issues)),
    },
  };
  if (kind === 'sick') {
    let from: string | undefined;
    let to: string | undefined;
    fields(v, p, issues, {
      ...idSpec,
      kind: { check: () => undefined },
      from: { check: (x, q) => void (from = checkDate(x, q, issues)) },
      to: { check: (x, q) => void (to = checkDate(x, q, issues)) },
    });
    checkRange(from, to, join(p, 'to'), issues, true);
  } else if (kind === 'freeMeal') {
    fields(v, p, issues, {
      ...idSpec,
      kind: { check: () => undefined },
      date: { check: (x, q) => void checkDate(x, q, issues) },
      meal: { check: (x, q) => void checkMeal(x, q, issues) },
    });
  } else {
    add(issues, 'badShape', join(p, 'kind'));
    if (has(v, 'id')) idSpec.id.check(get(v, 'id'), join(p, 'id'));
  }
  return id;
}

function checkWeek(
  v: unknown,
  p: string,
  issues: Issues,
  row: (item: Rec, ip: string) => void,
): void {
  if (!Array.isArray(v) || v.length !== 7) {
    add(issues, 'badShape', p);
    return;
  }
  v.forEach((item, i) => {
    if (isRec(item)) row(item, join(p, i));
    else add(issues, 'badShape', join(p, i));
  });
}

function seenOnce<K>(set: Set<K>, key: K, issues: Issues, code: ContextIssueCode, p: string): void {
  if (set.has(key)) add(issues, code, p);
  set.add(key);
}

/** Hard cap on reported issues; the last one is `tooMany` at the root when truncated. */
export const MAX_ISSUES = 100;
/** Truncates in place to at most `MAX_ISSUES`, ending with a root `tooMany` when cut. */
export function capIssues(issues: Issues): Issues {
  if (issues.length > MAX_ISSUES) {
    issues.length = MAX_ISSUES - 1;
    add(issues, 'tooMany', '', { max: MAX_ISSUES });
  }
  return issues;
}
function result(issues: Issues): { ok: boolean; errors: ContextIssue[] } {
  capIssues(issues);
  return { ok: issues.length === 0, errors: issues };
}

export function validateHouseholdContext(
  doc: unknown,
  memberIds: readonly string[],
): { ok: boolean; errors: ContextIssue[] } {
  const issues: Issues = [];
  if (!isRec(doc)) add(issues, 'badShape', '');
  else {
    let hasFreezer: boolean | undefined;
    const dupAtt = new Set<string>();
    const dupBusy = new Set<string>();
    const modeIds = new Set<string>();
    const eventIds = new Set<string>();
    fields(doc, '', issues, {
      v: {
        check: (x, q) => {
          if (x !== 1) add(issues, 'badShape', q);
        },
      },
      equipment: {
        check: (x, q) => {
          const e = checkEquipment(x, q, issues);
          hasFreezer = e === undefined ? undefined : e.includes('freezer');
        },
      },
      rhythm: {
        check: (x, q) => {
          checkRhythm(x, q, issues, hasFreezer);
        },
      },
      cooking: {
        check: (x, q) => {
          checkWeek(x, q, issues, (day, dp) => {
            fields(day, dp, issues, {
              lunch: {
                check: (c, cp) => {
                  checkCapacity(c, cp, issues, memberIds);
                },
              },
              dinner: {
                check: (c, cp) => {
                  checkCapacity(c, cp, issues, memberIds);
                },
              },
            });
          });
        },
      },
      pattern: {
        check: (x, q) => {
          if (!isRec(x)) {
            add(issues, 'badShape', q);
            return;
          }
          for (const k of Object.keys(x)) {
            if (!memberIds.includes(k)) add(issues, 'unknownMember', q);
            else
              checkWeek(x[k], join(q, k), issues, (day, dp) => {
                fields(day, dp, issues, {
                  lunch: { check: (a, ap) => void checkAtt(a, ap, issues, 'lunch') },
                  dinner: { check: (a, ap) => void checkAtt(a, ap, issues, 'dinner') },
                });
              });
          }
          for (const m of memberIds) if (!has(x, m)) add(issues, 'badShape', join(q, m));
        },
      },
      attendance: {
        check: (x, q) => {
          list(x, q, issues, B.maxOverrides, (item, ip) => {
            if (!isRec(item)) {
              add(issues, 'badShape', ip);
              return;
            }
            let m: string | undefined;
            let d: string | undefined;
            let k: string | undefined;
            fields(item, ip, issues, {
              memberId: { check: (y, yp) => void (m = checkMember(y, yp, issues, memberIds)) },
              date: { check: (y, yp) => void (d = checkDate(y, yp, issues)) },
              meal: { check: (y, yp) => void (k = checkMeal(y, yp, issues)) },
              value: {
                check: (y, yp) => void checkAtt(y, yp, issues, get(item, 'meal') as string),
              },
            });
            if (m !== undefined && d !== undefined && k !== undefined)
              seenOnce(dupAtt, JSON.stringify([m, d, k]), issues, 'duplicateEntry', ip);
          });
        },
      },
      busy: {
        check: (x, q) => {
          list(x, q, issues, B.maxBusy, (item, ip) => {
            if (!isRec(item)) {
              add(issues, 'badShape', ip);
              return;
            }
            let m: string | undefined;
            let d: string | undefined;
            fields(item, ip, issues, {
              memberId: { check: (y, yp) => void (m = checkMember(y, yp, issues, memberIds)) },
              date: { check: (y, yp) => void (d = checkDate(y, yp, issues)) },
              minutes: { check: (y, yp) => void checkMinutes(y, yp, issues) },
            });
            if (m !== undefined && d !== undefined)
              seenOnce(dupBusy, JSON.stringify([m, d]), issues, 'duplicateEntry', ip);
          });
        },
      },
      modes: {
        check: (x, q) => {
          list(x, q, issues, B.maxHouseholdModes, (item, ip) => {
            const id = checkHouseholdMode(item, ip, issues, true);
            if (id !== undefined) seenOnce(modeIds, id, issues, 'duplicateId', join(ip, 'id'));
          });
        },
      },
      events: {
        check: (x, q) => {
          list(x, q, issues, B.maxEvents, (item, ip) => {
            const id = checkEvent(item, ip, issues, memberIds, true);
            if (id !== undefined) seenOnce(eventIds, id, issues, 'duplicateId', join(ip, 'id'));
          });
        },
      },
      shopping: {
        opt: true,
        check: (x, q) => {
          if (!isRec(x)) {
            add(issues, 'badShape', q);
            return;
          }
          fields(x, q, issues, {
            budgetCents: {
              check: (y, yp) => {
                if (y !== null) checkBudget(y, yp, issues);
              },
            },
            mainStoreId: {
              check: (y, yp) => {
                if (y !== null) checkId(y, yp, issues);
              },
            },
          });
        },
      },
      novelty: { opt: true, check: (x, q) => void checkEnum(x, q, issues, NOVELTY_LEVELS) },
    });
  }
  return result(issues);
}

export function validatePersonContext(doc: unknown): { ok: boolean; errors: ContextIssue[] } {
  const issues: Issues = [];
  if (!isRec(doc)) add(issues, 'badShape', '');
  else {
    const ids = new Set<string>();
    const free = new Set<string>();
    fields(doc, '', issues, {
      v: {
        check: (x, q) => {
          if (x !== 1) add(issues, 'badShape', q);
        },
      },
      modes: {
        check: (x, q) => {
          list(x, q, issues, B.maxPrivateModes, (item, ip) => {
            const id = checkPrivateMode(item, ip, issues, true);
            if (id !== undefined) seenOnce(ids, id, issues, 'duplicateId', join(ip, 'id'));
            if (
              isRec(item) &&
              item.kind === 'freeMeal' &&
              isIsoDate(item.date) &&
              (item.meal === 'lunch' || item.meal === 'dinner')
            )
              seenOnce(free, `${item.date}|${item.meal}`, issues, 'duplicateEntry', ip);
          });
        },
      },
    });
  }
  return result(issues);
}
