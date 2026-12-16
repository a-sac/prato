import type { Result } from '../result';
import { SENSITIVITIES, SENSITIVITY_LEVELS } from '../sensitivities';
import {
  AVOIDABLE_TAGS,
  CHOOSABLE_SLOTS,
  FOOD_PREFS_BOUNDS as B,
  ONBOARDING_STATUSES,
  ONBOARDING_STEPS,
  TASTE_RATINGS,
  type FoodPrefs,
  type FoodPrefsOp,
  type TasteRating,
  type ValidFoodPrefs,
} from './types';
import {
  isFoodIdShape,
  isTasteRef,
  validateFoodPrefs,
  type FoodPrefsIssue,
  type FoodPrefsIssueCode,
} from './validate';

export interface FoodPrefsOpsContext {
  /** The food catalog: `setExcludedFood` may only add a food it knows. */
  readonly isFood: (foodId: string) => boolean;
}

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const inList = (list: readonly string[], v: unknown): boolean =>
  typeof v === 'string' && list.includes(v);

/** Payload keys per op (besides `op`); each op's body is closed. */
const OP_KEYS: Readonly<Record<FoodPrefsOp['op'], readonly string[]>> = {
  setSensitivity: ['id', 'level'],
  setExcludedFood: ['foodId', 'excluded'],
  setSmallOkCap: ['cap'],
  setAvoidTag: ['tag', 'avoid'],
  setPersonalSlots: ['slots'],
  rate: ['ref', 'rating'],
  setStep: ['step', 'done'],
  setOnboarding: ['status'],
};
const OPS = Object.keys(OP_KEYS);

function checkOp(o: unknown, p: string, ctx: FoodPrefsOpsContext, issues: FoodPrefsIssue[]): void {
  const err = (code: FoodPrefsIssueCode, path: string) => issues.push({ code, path });
  if (!isObj(o)) return void err('badShape', p);
  if (!inList(OPS, o.op)) return void err('badCode', `${p}.op`);
  const keys = OP_KEYS[o.op as FoodPrefsOp['op']];
  if (Object.keys(o).some((k) => k !== 'op' && !keys.includes(k)) || keys.some((k) => !has(o, k)))
    return void err('badShape', p);
  const bool = (k: string) => {
    if (typeof o[k] !== 'boolean') err('badShape', `${p}.${k}`);
  };
  const code = (k: string, list: readonly string[], nullable = false) => {
    if (!(nullable && o[k] === null) && !inList(list, o[k])) err('badCode', `${p}.${k}`);
  };
  switch (o.op as FoodPrefsOp['op']) {
    case 'setSensitivity':
      code('id', SENSITIVITIES);
      if (
        o.level !== null &&
        (!inList(SENSITIVITY_LEVELS, o.level) || (o.id === 'lactose' && o.level === 'allergy'))
      )
        err('badLevel', `${p}.level`);
      return;
    case 'setExcludedFood':
      if (!isFoodIdShape(o.foodId)) err('badId', `${p}.foodId`);
      // Removing is always allowed, so a food that left the catalog can still be taken off.
      else if (o.excluded === true && !ctx.isFood(o.foodId)) err('unknownFood', `${p}.foodId`);
      bool('excluded');
      return;
    case 'setSmallOkCap':
      if (o.cap === null) return;
      if (typeof o.cap !== 'number') err('badShape', `${p}.cap`);
      else if (!Number.isInteger(o.cap) || o.cap < B.smallOkCap.min || o.cap > B.smallOkCap.max)
        err('outOfBounds', `${p}.cap`);
      return;
    case 'setAvoidTag':
      code('tag', AVOIDABLE_TAGS);
      bool('avoid');
      return;
    case 'setPersonalSlots': {
      const s = o.slots;
      if (s === null) return;
      if (!Array.isArray(s) || s.length > CHOOSABLE_SLOTS.length)
        return void err('badShape', `${p}.slots`);
      const seen = new Set<unknown>();
      // Index loop: a hole in a sparse array is `badShape` (`forEach` would skip it).
      for (let i = 0; i < s.length; i += 1) {
        const q = `${p}.slots[${String(i)}]`;
        const x: unknown = s[i];
        if (!(i in s)) err('badShape', q);
        else if (!inList(CHOOSABLE_SLOTS, x)) err('badCode', q);
        else if (seen.has(x)) err('badOrder', q);
        seen.add(x);
      }
      return;
    }
    case 'rate':
      if (typeof o.ref !== 'string' || !isTasteRef(o.ref)) err('badRef', `${p}.ref`);
      code('rating', TASTE_RATINGS, true);
      return;
    case 'setStep':
      code('step', ONBOARDING_STEPS);
      bool('done');
      return;
    case 'setOnboarding':
      code('status', ONBOARDING_STATUSES);
      return;
  }
}

/** `list` filtered to the members of `set`, so every set-valued field stays in canonical order. */
const inOrder = <T extends string>(list: readonly T[], set: ReadonlySet<string>): T[] =>
  list.filter((x) => set.has(x));

const toggle = (set: Set<string>, v: string, on: boolean): void => {
  if (on) set.add(v);
  else set.delete(v);
};

/**
 * Applies 1–20 ops (AC2). Every op is an idempotent set on one key, so ops on different keys
 * commute and the last op on a key wins. Any invalid op, or a result outside the doc's bounds,
 * rejects the whole call: `prefs` is never mutated and the caller keeps it unchanged.
 */
export function applyFoodPrefsOps(
  prefs: FoodPrefs,
  ops: unknown,
  ctx: FoodPrefsOpsContext,
): Result<ValidFoodPrefs, 'invalid', FoodPrefsIssueCode> {
  const invalid = (issues: readonly FoodPrefsIssue[]) =>
    ({ ok: false, error: 'invalid', issues }) as const;
  const before = validateFoodPrefs(prefs);
  if (!before.ok) return invalid(before.issues);
  if (!Array.isArray(ops) || ops.length === 0) return invalid([{ code: 'badShape', path: 'ops' }]);
  if (ops.length > B.maxOps)
    return invalid([{ code: 'tooMany', path: 'ops', params: { max: B.maxOps } }]);
  const issues: FoodPrefsIssue[] = [];
  // Index loop: a hole in a sparse array is checked too (as `undefined`, so `badShape`).
  for (let i = 0; i < ops.length; i += 1) {
    const o: unknown = i in ops ? (ops as readonly unknown[])[i] : undefined;
    checkOp(o, `ops[${String(i)}]`, ctx, issues);
  }
  if (issues.length > 0) return invalid(issues);

  const levels = new Map(prefs.sensitivities.map((s) => [s.id as string, s.level]));
  const foods = new Set(prefs.excludedFoodIds);
  let cap = prefs.smallOkWeeklyCap;
  const avoid = new Set<string>(prefs.avoidTags);
  let slots: Set<string> | null = prefs.personalSlots ? new Set(prefs.personalSlots) : null;
  const taste = new Map<string, TasteRating>(Object.entries(prefs.taste));
  let status = prefs.onboarding.status;
  const done = new Set<string>(prefs.onboarding.done);

  for (const o of ops as readonly FoodPrefsOp[]) {
    switch (o.op) {
      case 'setSensitivity':
        if (o.level === null) levels.delete(o.id);
        else levels.set(o.id, o.level);
        break;
      case 'setExcludedFood':
        toggle(foods, o.foodId, o.excluded);
        break;
      case 'setSmallOkCap':
        cap = o.cap;
        break;
      case 'setAvoidTag':
        toggle(avoid, o.tag, o.avoid);
        break;
      case 'setPersonalSlots':
        slots = o.slots === null ? null : new Set(o.slots);
        break;
      case 'rate':
        if (o.rating === null) taste.delete(o.ref);
        else taste.set(o.ref, o.rating);
        break;
      case 'setStep':
        toggle(done, o.step, o.done);
        break;
      case 'setOnboarding':
        status = o.status;
        break;
    }
  }

  const next: FoodPrefs = {
    v: prefs.v,
    sensitivities: SENSITIVITIES.flatMap((id) => {
      const level = levels.get(id);
      return level === undefined ? [] : [{ id, level }];
    }),
    excludedFoodIds: [...foods].sort(),
    smallOkWeeklyCap: cap,
    avoidTags: inOrder(AVOIDABLE_TAGS, avoid),
    personalSlots: slots === null ? null : inOrder(CHOOSABLE_SLOTS, slots),
    taste: Object.fromEntries([...taste].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    onboarding: { status, done: inOrder(ONBOARDING_STEPS, done) },
  };
  const after = validateFoodPrefs(next);
  return after.ok ? { ok: true, value: next as ValidFoodPrefs } : invalid(after.issues);
}
