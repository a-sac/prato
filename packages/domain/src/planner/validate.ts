import { EQUIPMENT, type CookingRhythm } from '../context/types';
import { addDays, isIsoDate, weekdayOf } from '../dates';
import { EXCHANGE_CATEGORIES } from '../foods/types';
import { DAY_TYPES } from '../plan-rules/types';
import { validatePlanRules } from '../plan-rules/validate';
import { RECIPE_PROTEINS } from '../recipes/types';
import type { Issue } from '../result';
import { SENSITIVITIES, SENSITIVITY_LEVELS } from '../sensitivities';
import { PLANNER_BOUNDS as B } from './bounds';
import { cellKey } from './cells';
import { PERSONAL_SLOTS } from './types';

export const PLANNER_ISSUE_CODES = [
  'badShape',
  'notFinite',
  'outOfBounds',
  'badStep',
  'tooMany',
  'duplicateId',
  'unknownMember',
  'badDate',
  'invalidRules',
  'unknownRecipe',
  'badCell',
  /** `generateWeek` only (`FixedRefusal`, server-only): a fixed meal breaks a `checkWeek` rule for its cell. */
  'fixedViolates',
] as const;
export type PlannerIssueCode = (typeof PLANNER_ISSUE_CODES)[number];

export interface PlannerValidation {
  readonly ok: boolean;
  readonly errors: readonly Issue<PlannerIssueCode>[];
}

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const MEALS = ['lunch', 'dinner'] as const;
const RHYTHM_KINDS: readonly CookingRhythm['kind'][] = [
  'everyMeal',
  'cookOnceEatTwice',
  'everyFewDays',
  'batch',
];

/**
 * Checks a `PlannerInput` built by the server (or patched by a model). Total over `unknown`: a
 * missing or mistyped container is `badShape` at its path and not descended into. Reports every
 * issue in input order. Issues carry codes, paths and numeric params only, never ids or text.
 */
export function validatePlannerInput(input: unknown): PlannerValidation {
  const errors: Issue<PlannerIssueCode>[] = [];
  const err = (code: PlannerIssueCode, path: string, params?: Record<string, number>) => {
    errors.push(params ? { code, path, params } : { code, path });
  };
  const obj = (v: unknown, p: string): Obj | undefined => {
    if (isObj(v)) return v;
    err('badShape', p);
    return undefined;
  };
  const arr = (v: unknown, p: string, max?: number): readonly unknown[] | undefined => {
    if (!Array.isArray(v)) {
      err('badShape', p);
      return undefined;
    }
    if (max !== undefined && v.length > max) {
      err('tooMany', p, { max });
      return undefined;
    }
    return v as unknown[];
  };
  const num = (
    v: unknown,
    p: string,
    r: { readonly min: number; readonly max: number },
    integer = false,
  ): number | undefined => {
    if (typeof v !== 'number') err('badShape', p);
    else if (!Number.isFinite(v)) err('notFinite', p);
    else if (v < r.min || v > r.max) err('outOfBounds', p, { min: r.min, max: r.max });
    else if (integer && !Number.isInteger(v)) err('badStep', p, { step: 1 });
    else return v;
    return undefined;
  };
  const str = (v: unknown, p: string): string | undefined => {
    if (typeof v === 'string') return v;
    err('badShape', p);
    return undefined;
  };
  const oneOf = (v: unknown, p: string, allowed: readonly string[]): string | undefined => {
    if (typeof v === 'string' && allowed.includes(v)) return v;
    err('badShape', p);
    return undefined;
  };
  /** An array of distinct values from `allowed`. */
  const setOf = (v: unknown, p: string, allowed: readonly string[], max?: number) => {
    const a = arr(v, p, max);
    if (!a) return;
    const seen = new Set<string>();
    a.forEach((x, i) => {
      const s = oneOf(x, `${p}[${String(i)}]`, allowed);
      if (s === undefined) return;
      if (seen.has(s)) err('duplicateId', `${p}[${String(i)}]`);
      seen.add(s);
    });
  };
  const strings = (v: unknown, p: string, max: number) => {
    const a = arr(v, p, max);
    a?.forEach((x, i) => str(x, `${p}[${String(i)}]`));
  };

  const root = obj(input, '');
  if (!root) return { ok: false, errors };

  // start
  const start = root.start;
  const startOk = isIsoDate(start) && weekdayOf(start) === 0;
  if (!startOk) err('badDate', 'start');

  // eaters first in meaning (days reference them), but reported in input order below.
  const eaterIds = new Set<string>();
  const eatersRaw = root.eaters;
  if (Array.isArray(eatersRaw)) {
    for (const e of eatersRaw as unknown[]) {
      if (isObj(e) && typeof e.memberId === 'string') eaterIds.add(e.memberId);
    }
  }
  const recipeIds = new Set<string>();
  const recipesRaw = root.recipes;
  if (Array.isArray(recipesRaw)) {
    for (const r of recipesRaw as unknown[]) {
      if (isObj(r) && typeof r.id === 'string') recipeIds.add(r.id);
    }
  }
  const member = (v: unknown, p: string) => {
    const s = str(v, p);
    if (s !== undefined && !eaterIds.has(s)) err('unknownMember', p);
  };

  // days, and (032e) the days ahead: consecutive from `start` (or from `start + 7`).
  const cellKeys = new Set<string>();
  const aheadKeys = new Set<string>();
  const dayList = (
    v: unknown,
    path: string,
    offset: number,
    keysOut: Set<string>,
  ): readonly unknown[] | undefined => {
    const list = arr(v, path);
    if (offset === 0 && list && list.length !== B.days)
      err('badShape', path, { min: B.days, max: B.days });
    if (offset > 0 && list && list.length > B.days) {
      err('tooMany', path, { max: B.days });
      return undefined;
    }
    list?.forEach((d, i) => {
      dayContext(d, `${path}[${String(i)}]`, offset + i, keysOut);
    });
    return list;
  };
  const dayContext = (d: unknown, p: string, index: number, keysOut: Set<string>) => {
    const day = obj(d, p);
    if (!day) return;
    const date = day.date;
    const dateOk = startOk && isIsoDate(date) && date === addDays(start, index);
    if (!isIsoDate(date) || (startOk && !dateOk)) err('badDate', `${p}.date`);
    const meals = obj(day.meals, `${p}.meals`);
    if (!meals) return;
    for (const meal of MEALS) {
      const mp = `${p}.meals.${meal}`;
      const m = obj(meals[meal], mp);
      if (!m) continue;
      const seen = new Set<string>();
      const lists = { diners: [] as string[], lunchboxes: [] as string[], out: [] as string[] };
      for (const list of ['diners', 'lunchboxes', 'out'] as const) {
        const a = arr(m[list], `${mp}.${list}`);
        const ok = lists[list];
        a?.forEach((x, j) => {
          const xp = `${mp}.${list}[${String(j)}]`;
          const s = str(x, xp);
          if (s === undefined) return;
          if (seen.has(s)) err('duplicateId', xp);
          else if (!eaterIds.has(s)) err('unknownMember', xp);
          else ok.push(s);
          seen.add(s);
        });
      }
      if (meal === 'dinner' && lists.lunchboxes.length > 0) {
        err('badShape', `${mp}.lunchboxes`);
      }
      if (m.cook !== null) member(m.cook, `${mp}.cook`);
      num(m.minutes, `${mp}.minutes`, B.minutes);
      if (dateOk) {
        const [only, second] = lists.diners;
        if (second !== undefined) keysOut.add(cellKey(date, meal, 'shared', null));
        else if (only !== undefined) keysOut.add(cellKey(date, meal, 'individual', only));
        if (meal === 'lunch') {
          for (const id of lists.lunchboxes) keysOut.add(cellKey(date, meal, 'lunchbox', id));
        }
      }
    }
  };
  const days = dayList(root.days, 'days', 0, cellKeys);
  if (root.ahead !== undefined) {
    const ahead = obj(root.ahead, 'ahead');
    if (ahead) dayList(ahead.days, 'ahead.days', B.days, aheadKeys);
  }

  // household
  const h = obj(root.household, 'household');
  if (h) {
    setOf(h.equipment, 'household.equipment', EQUIPMENT);
    const rhythm = obj(h.rhythm, 'household.rhythm');
    if (rhythm) {
      const rp = 'household.rhythm';
      const kind = oneOf(rhythm.kind, `${rp}.kind`, RHYTHM_KINDS);
      // 032a: leftovers read the batch days; a `batch` week needs at least one, others may omit them.
      if (rhythm.batchDays !== undefined || kind === 'batch') {
        const bd = arr(rhythm.batchDays, `${rp}.batchDays`, B.days);
        if (bd?.length === 0 && kind === 'batch')
          err('outOfBounds', `${rp}.batchDays`, { min: 1, max: B.days });
        const seenDays = new Set<number>();
        bd?.forEach((x, i) => {
          const dp = `${rp}.batchDays[${String(i)}]`;
          const n = num(x, dp, { min: 0, max: B.days - 1 }, true);
          if (n === undefined) return;
          if (seenDays.has(n)) err('duplicateId', dp);
          seenDays.add(n);
        });
      }
      num(rhythm.fridgeDays, `${rp}.fridgeDays`, B.fridgeDays, true);
      if (typeof rhythm.useFreezer !== 'boolean') err('badShape', `${rp}.useFreezer`);
    }
  }

  // eaters
  const eaters = arr(eatersRaw, 'eaters', B.maxEaters);
  const seenEaters = new Set<string>();
  eaters?.forEach((e, i) => {
    const p = `eaters[${String(i)}]`;
    const o = obj(e, p);
    if (!o) return;
    const id = str(o.memberId, `${p}.memberId`);
    if (id !== undefined) {
      if (seenEaters.has(id)) err('duplicateId', `${p}.memberId`);
      seenEaters.add(id);
    }
    if (o.rules !== null && !validatePlanRules(o.rules).ok) err('invalidRules', `${p}.rules`);
    const dt = arr(o.dayTypes, `${p}.dayTypes`);
    if (dt && dt.length !== B.days) err('badShape', `${p}.dayTypes`, { min: B.days, max: B.days });
    else dt?.forEach((x, j) => oneOf(x, `${p}.dayTypes[${String(j)}]`, DAY_TYPES));
    const sens = arr(o.sensitivities, `${p}.sensitivities`, SENSITIVITIES.length);
    const seenSens = new Set<string>();
    sens?.forEach((s, j) => {
      const sp = `${p}.sensitivities[${String(j)}]`;
      const so = obj(s, sp);
      if (!so) return;
      const sid = oneOf(so.id, `${sp}.id`, SENSITIVITIES);
      oneOf(so.level, `${sp}.level`, SENSITIVITY_LEVELS);
      if (sid === undefined) return;
      if (seenSens.has(sid)) err('duplicateId', `${sp}.id`);
      seenSens.add(sid);
    });
    strings(o.avoidTags, `${p}.avoidTags`, B.maxTags);
    strings(o.blocked, `${p}.blocked`, B.maxBlocked);
    strings(o.excludedFoodIds, `${p}.excludedFoodIds`, B.maxExcludedFoods);
    if (o.smallOkWeeklyCap !== null)
      num(o.smallOkWeeklyCap, `${p}.smallOkWeeklyCap`, B.smallOkWeeklyCap, true);
    if (o.personalSlots !== null) setOf(o.personalSlots, `${p}.personalSlots`, PERSONAL_SLOTS);
    // 032a: absent means `true` (the DB default); anything but a boolean is refused.
    if (o.acceptsLeftovers !== undefined && typeof o.acceptsLeftovers !== 'boolean')
      err('badShape', `${p}.acceptsLeftovers`);
    if (o.affinity !== undefined) {
      const own = obj(o.affinity, `${p}.affinity`);
      if (own) for (const k of Object.keys(own)) num(own[k], `${p}.affinity`, B.affinity);
    }
  });

  // recipes
  const recipes = arr(recipesRaw, 'recipes', B.maxRecipes);
  const seenRecipes = new Set<string>();
  recipes?.forEach((r, i) => {
    const p = `recipes[${String(i)}]`;
    const o = obj(r, p);
    if (!o) return;
    const id = str(o.id, `${p}.id`);
    if (id !== undefined) {
      if (seenRecipes.has(id)) err('duplicateId', `${p}.id`);
      seenRecipes.add(id);
    }
    if (typeof o.known !== 'boolean') err('badShape', `${p}.known`);
    setOf(o.meals, `${p}.meals`, MEALS);
    num(o.totalMinutes, `${p}.totalMinutes`, B.minutes);
    num(o.activeMinutes, `${p}.activeMinutes`, B.minutes);
    setOf(o.equipment, `${p}.equipment`, EQUIPMENT);
    setOf(o.contains, `${p}.contains`, SENSITIVITIES);
    strings(o.tags, `${p}.tags`, B.maxTags);
    oneOf(o.protein, `${p}.protein`, RECIPE_PROTEINS);
    num(o.servings, `${p}.servings`, B.servings, true);
    const ings = arr(o.ingredients, `${p}.ingredients`, B.maxIngredients);
    ings?.forEach((x, j) => {
      const ip = `${p}.ingredients[${String(j)}]`;
      const io = obj(x, ip);
      if (!io) return;
      str(io.key, `${ip}.key`);
      if (io.foodId !== undefined) str(io.foodId, `${ip}.foodId`);
      if (io.grams !== undefined) num(io.grams, `${ip}.grams`, B.grams);
    });
  });

  // categoryOfFood
  const cats = obj(root.categoryOfFood, 'categoryOfFood');
  if (cats)
    for (const k of Object.keys(cats)) oneOf(cats[k], 'categoryOfFood', EXCHANGE_CATEGORIES);

  // containsOfFood: 026's allergen lists; paths never carry a food id.
  const allergens = obj(root.containsOfFood, 'containsOfFood');
  const foodKeys = allergens ? Object.keys(allergens) : [];
  if (allergens && foodKeys.length > B.maxContainsFoods)
    err('tooMany', 'containsOfFood', { max: B.maxContainsFoods });
  else if (allergens)
    for (const k of foodKeys) {
      const list: unknown = allergens[k];
      const known = (x: unknown) => (SENSITIVITIES as readonly unknown[]).includes(x);
      if (Array.isArray(list) && list.length > B.maxContainsPerFood)
        err('tooMany', 'containsOfFood', { max: B.maxContainsPerFood });
      else if (!Array.isArray(list) || !list.every(known)) err('badShape', 'containsOfFood');
      else if (new Set(list).size !== list.length) err('duplicateId', 'containsOfFood');
    }

  num(root.seed, 'seed', B.seed, true);
  if (root.stableDraws !== undefined && typeof root.stableDraws !== 'boolean')
    err('badShape', 'stableDraws');
  const novelty = obj(root.novelty, 'novelty');
  if (novelty) {
    num(novelty.maxNew, 'novelty.maxNew', B.maxNew, true);
    if (novelty.strict !== undefined && typeof novelty.strict !== 'boolean')
      err('badShape', 'novelty.strict');
  }

  const recent = arr(root.recent, 'recent', B.maxRecent);
  recent?.forEach((x, i) => {
    const p = `recent[${String(i)}]`;
    const o = obj(x, p);
    if (!o) return;
    str(o.recipeId, `${p}.recipeId`);
    if (!isIsoDate(o.date)) err('badDate', `${p}.date`);
  });

  const aff = obj(root.affinity, 'affinity');
  if (aff) for (const k of Object.keys(aff)) num(aff[k], 'affinity', B.affinity);

  // 032e: cooks of the seven days before `start`, distinct keys that are not cells of the week.
  const carryKeys = new Set<string>();
  if (root.carryIn !== undefined) {
    const carry = arr(root.carryIn, 'carryIn', B.maxCarryIn);
    carry?.forEach((x, i) => {
      const p = `carryIn[${String(i)}]`;
      const o = obj(x, p);
      if (!o) return;
      const key = str(o.key, `${p}.key`);
      if (key !== undefined) {
        if (carryKeys.has(key) || cellKeys.has(key)) err('duplicateId', `${p}.key`);
        carryKeys.add(key);
      }
      const d = o.date;
      if (!isIsoDate(d) || (startOk && (d < addDays(start, -B.days) || d >= start)))
        err('badDate', `${p}.date`);
      oneOf(o.meal, `${p}.meal`, MEALS);
      const who = arr(o.eaters, `${p}.eaters`, B.maxEaters);
      if (who?.length === 0) err('badShape', `${p}.eaters`);
      who?.forEach((x, j) => {
        member(x, `${p}.eaters[${String(j)}]`);
      });
      if (o.aheadEaters !== undefined)
        arr(o.aheadEaters, `${p}.aheadEaters`, B.maxEaters)?.forEach((x, j) => {
          member(x, `${p}.aheadEaters[${String(j)}]`);
        });
      const rid = str(o.recipeId, `${p}.recipeId`);
      if (rid !== undefined && !recipeIds.has(rid)) err('unknownRecipe', `${p}.recipeId`);
    });
  }

  // Without a valid start (or days) no cell key can be known: report the root error only.
  const cellsKnown = startOk && days !== undefined;
  const fixed = arr(root.fixed, 'fixed', B.maxFixed);
  const seenFixed = new Set<string>();
  fixed?.forEach((x, i) => {
    const p = `fixed[${String(i)}]`;
    const o = obj(x, p);
    if (!o) return;
    const key = str(o.key, `${p}.key`);
    if (key !== undefined) {
      if (seenFixed.has(key)) err('duplicateId', `${p}.key`);
      else if (cellsKnown && !cellKeys.has(key)) err('badCell', `${p}.key`);
      seenFixed.add(key);
    }
    const rid = str(o.recipeId, `${p}.recipeId`);
    if (rid !== undefined && !recipeIds.has(rid)) err('unknownRecipe', `${p}.recipeId`);
    if (o.leftoverOf !== undefined) {
      const lo = str(o.leftoverOf, `${p}.leftoverOf`);
      if (
        lo !== undefined &&
        ((cellsKnown && !cellKeys.has(lo) && !carryKeys.has(lo)) || lo === key)
      )
        err('badCell', `${p}.leftoverOf`);
    }
  });

  return { ok: errors.length === 0, errors };
}
