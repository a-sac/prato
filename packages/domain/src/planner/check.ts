import type { PersonId } from '../context/types';
import { daysBetween } from '../dates';
import type { CountRule } from '../plan-rules/types';
import { FREEZES_TAG, PACKABLE_TAG, type PlannerRecipe } from '../recipes/types';
import { FIT_EPSILON, PLANNER_QUOTAS, SMALL_OK_WEEKLY_CAP_DEFAULT } from './bounds';
import { mealCells } from './cells';
import {
  fitWithExtrasFor,
  hardHit,
  prepareEaters,
  smallOkHit,
  type PreparedEater,
} from './eligible';
import { canBeMain, eaterPortion, EXTRA_TAG, mealNeed } from './extras';
import { isEarlier, leftoverRoot, leftoverState } from './leftovers';
import {
  EXTRA_ROLES,
  type CheckedMeal,
  type MealCell,
  type PersonalViolationCode,
  type PlannedExtra,
  type PlannerInput,
  type SharedViolationCode,
  type Violation,
  type WeekCheck,
} from './types';

/** A meal's extras; anything but an array reads as one malformed extra (fail closed). */
const extrasOf = (m: CheckedMeal): readonly (PlannedExtra | null)[] => {
  const xs: unknown = m.extras;
  if (xs === undefined) return [];
  return Array.isArray(xs) ? (xs as readonly (PlannedExtra | null)[]) : [null];
};

const isRole = (v: unknown): boolean => (EXTRA_ROLES as readonly unknown[]).includes(v);

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Chronological order of meals: date, lunch before dinner, then key. */
const order = (x: CheckedMeal) => `${x.date}:${x.meal === 'lunch' ? '0' : '1'}:${x.key}`;

const tagMaxRules = (p: PreparedEater): readonly (CountRule & { readonly max: number })[] =>
  (p.eater.rules?.rules ?? []).filter(
    (r): r is CountRule & { readonly max: number } =>
      r.kind === 'count' && r.subject.type === 'tag' && r.max !== undefined,
  );

/**
 * The independent validator for any week or patch (CLAUDE.md rule 2) and the planner's test oracle.
 * Assumes `validatePlannerInput(input).ok` and a well-formed `week` (the server validates its shape
 * first). Empty (`shared: []`, `personal: {}`) iff the week is valid; gate on `isWeekValid` of this
 * full result, never on one member's projection. Shared violations name a cell only, and never carry
 * anything derived from one member's private data except `notForEveryone`, which only appears on a
 * `shared` cell; on a single-eater cell (individual, lunch box) that eater's hits are personal only.
 * Anything about one member's diet or health is under `personal[memberId]`.
 */
export function checkWeek(
  week: { readonly meals: readonly CheckedMeal[] },
  input: PlannerInput,
): WeekCheck {
  const cells = mealCells(input.days);
  const cellByKey = new Map<string, MealCell>(cells.map((c) => [c.key, c]));
  const prepared = prepareEaters(input);
  const preparedById = new Map(prepared.map((p) => [p.eater.memberId, p]));
  const recipes = new Map<string, PlannerRecipe>(input.recipes.map((r) => [r.id, r]));
  const shared: Violation<SharedViolationCode>[] = [];
  const personal = new Map<PersonId, Violation<PersonalViolationCode>[]>();
  const addShared = (code: SharedViolationCode, key: string) => shared.push({ code, key });
  const addPersonal = (id: PersonId, v: Violation<PersonalViolationCode>) => {
    const list = personal.get(id) ?? [];
    list.push(v);
    personal.set(id, list);
  };

  const firstByKey = new Map<string, CheckedMeal>();
  for (const m of week.meals) if (!firstByKey.has(m.key)) firstByKey.set(m.key, m);

  // 032a: a fresh cook covers at most `maxLeftovers` reheated meals; later ones are refused.
  const overCap = new Set<string>();
  const dependents = new Map<string, number>();
  for (const m of [...firstByKey.values()].sort((a, b) => (order(a) < order(b) ? -1 : 1))) {
    if (m.leftoverOf === null) continue;
    const root = leftoverRoot(m, firstByKey);
    if (!root) continue;
    const n = (dependents.get(root.key) ?? 0) + 1;
    dependents.set(root.key, n);
    if (n > PLANNER_QUOTAS.maxLeftovers) overCap.add(m.key);
  }

  // 032f: per extra batch, as `planExtras` counts it: the cook's eaters, then every home meal
  // after it up to the reheated one whose eaters all ate the cook, served or not (so a batch's life
  // depends on attendance alone). At most `maxLeftovers` such meals, never below zero servings.
  const eaterById = new Map(input.eaters.map((e) => [e.memberId, e]));
  const portionOf = (id: PersonId) => eaterPortion(eaterById.get(id));
  const batchKey = (key: string, role: unknown) => `${key}\u0000${String(role)}`;
  const cellIdx = new Map(cells.map((c, i) => [c.key, i]));
  const extraBad = new Set<string>();
  const extraOverCap = new Set<string>();
  for (const m of firstByKey.values())
    for (const x of extrasOf(m)) {
      if (!x || typeof x !== 'object') continue;
      if (x.leftoverOf === null) {
        const r = recipes.get(x.recipeId);
        if (r && r.servings - mealNeed(m.eaters, portionOf) < -FIT_EPSILON)
          extraBad.add(batchKey(m.key, x.role));
        continue;
      }
      const root = cellByKey.get(x.leftoverOf);
      const cooked = firstByKey.get(x.leftoverOf);
      const cook = cooked
        ? extrasOf(cooked).find((y) => y?.role === x.role && y.leftoverOf === null)
        : undefined;
      const r = cook ? recipes.get(cook.recipeId) : undefined;
      const from = cellIdx.get(x.leftoverOf);
      const to = cellIdx.get(m.key);
      // A missing or later cook is `badLeftover` below.
      if (!root || !r || from === undefined || to === undefined || to <= from) continue;
      let left = r.servings - mealNeed(root.eaters, portionOf);
      let n = 0;
      for (const c of cells.slice(from + 1, to + 1)) {
        if (c.kind === 'lunchbox' || !c.eaters.every((id) => root.eaters.includes(id))) continue;
        left -= mealNeed(c.eaters, portionOf);
        n += 1;
      }
      if (n > PLANNER_QUOTAS.maxLeftovers) extraOverCap.add(batchKey(m.key, x.role));
      if (left < -FIT_EPSILON) extraBad.add(batchKey(m.key, x.role));
    }

  const seen = new Set<string>();
  const eaten: { meal: CheckedMeal; recipe: PlannerRecipe }[] = [];
  for (const m of week.meals) {
    const cell = cellByKey.get(m.key);
    if (
      !cell ||
      seen.has(m.key) ||
      m.date !== cell.date ||
      m.meal !== cell.meal ||
      m.kind !== cell.kind ||
      !sameList(m.eaters, cell.eaters)
    ) {
      addShared('wrongEaters', m.key);
    }
    const duplicate = seen.has(m.key);
    seen.add(m.key);
    if (duplicate) continue;

    if (m.recipeId === null) {
      if (m.leftoverOf !== null) addShared('badLeftover', m.key);
      if (extrasOf(m).length > 0) addShared('badExtra', m.key);
      continue;
    }
    const recipe = recipes.get(m.recipeId);
    if (!recipe) {
      addShared('unknownRecipe', m.key);
      continue;
    }
    eaten.push({ meal: m, recipe });
    if (!recipe.meals.includes(m.meal)) addShared('wrongMeal', m.key);

    const leftover = m.leftoverOf !== null;
    if (m.leftoverOf !== null) {
      const src = firstByKey.get(m.leftoverOf);
      const root = leftoverRoot(m, firstByKey);
      const age = root ? daysBetween(root.date, m.date) : Infinity;
      // Beyond the fridge days only from the freezer: a `freezes` dish, at most 7 days old.
      const ageOk =
        leftoverState(age, input.household.rhythm, recipe.tags.includes(FREEZES_TAG)) !== 'expired';
      if (
        !src ||
        !root ||
        !isEarlier(src, m) ||
        src.recipeId !== m.recipeId ||
        !ageOk ||
        // Never to someone who did not eat the cook: a hidden dish stays hidden (032a privacy).
        !m.eaters.every((id) => root.eaters.includes(id)) ||
        overCap.has(m.key)
      ) {
        addShared('badLeftover', m.key);
      }
    }
    // A leftover is reheated, not cooked: time and equipment were judged at its source.
    if (!leftover) {
      if (!recipe.equipment.every((e) => input.household.equipment.includes(e)))
        addShared('equipment', m.key);
      const minutes = cell?.minutes ?? 0;
      const noCookTime = cell !== undefined && cell.kind !== 'lunchbox' && minutes === 0;
      if (cell && (noCookTime || recipe.totalMinutes > minutes)) addShared('tooLong', m.key);
    }
    if ((cell?.packable ?? m.kind === 'lunchbox') && !recipe.tags.includes(PACKABLE_TAG))
      addShared('notPackable', m.key);

    // 032f: soup starters and desserts are judged like meals: one per role, on a filled home
    // meal, cooked where there is time for them or reheated from an earlier batch its eaters ate.
    const extraRecipes: PlannerRecipe[] = [];
    let reheatedExtra = false;
    const roles = new Set<unknown>();
    // A dessert is never a main (032f).
    let badExtra =
      !canBeMain(recipe) || (extrasOf(m).length > 0 && (cell?.kind ?? m.kind) === 'lunchbox');
    for (const x of extrasOf(m)) {
      if (!x || !isRole(x.role) || roles.has(x.role)) {
        badExtra = true;
        continue;
      }
      roles.add(x.role);
      const r = recipes.get(x.recipeId);
      if (!r) {
        addShared('unknownRecipe', m.key);
        continue;
      }
      if (
        !r.tags.includes(EXTRA_TAG[x.role]) ||
        // An extra is never its own meal's main.
        r.id === recipe.id ||
        extraBad.has(batchKey(m.key, x.role))
      )
        badExtra = true;
      extraRecipes.push(r);
      eaten.push({ meal: m, recipe: r });
      if (!r.meals.includes(m.meal)) addShared('wrongMeal', m.key);
      if (x.leftoverOf === null) {
        if (!r.equipment.every((e) => input.household.equipment.includes(e)))
          addShared('equipment', m.key);
        const minutes = cell?.minutes ?? 0;
        if (cell && (minutes === 0 || r.totalMinutes > minutes)) addShared('tooLong', m.key);
        continue;
      }
      reheatedExtra = true;
      const root = firstByKey.get(x.leftoverOf);
      const cook = root
        ? extrasOf(root).find((y) => y?.role === x.role && y.leftoverOf === null)
        : undefined;
      const age = root ? daysBetween(root.date, m.date) : Infinity;
      if (
        !root ||
        cook?.recipeId !== x.recipeId ||
        !isEarlier(root, m) ||
        leftoverState(age, input.household.rhythm, r.tags.includes(FREEZES_TAG)) === 'expired' ||
        !m.eaters.every((id) => root.eaters.includes(id)) ||
        extraOverCap.has(batchKey(m.key, x.role))
      )
        addShared('badLeftover', m.key);
    }
    if (badExtra) addShared('badExtra', m.key);

    const diners = new Set(m.eaters);
    let notForEveryone = false;
    let unknownEater = false;
    for (const id of diners) {
      const p = preparedById.get(id);
      // Fail closed: someone the planner knows nothing about can never be cleared.
      if (!p) {
        unknownEater = true;
        continue;
      }
      const codes = new Set<PersonalViolationCode>();
      for (const r of [recipe, ...extraRecipes]) {
        const hit = hardHit(p, r);
        if (hit) codes.add(hit);
      }
      if ((leftover || reheatedExtra) && p.eater.acceptsLeftovers === false)
        codes.add('noLeftovers');
      for (const code of codes) addPersonal(id, { code, key: m.key });
      if (codes.size > 0) notForEveryone = true;
      const fit = fitWithExtrasFor(p, recipe, extraRecipes, m.date, m.meal);
      if (fit && !fit.ok) addPersonal(id, { code: 'excess', key: m.key });
    }
    if (unknownEater) addShared('unknownEater', m.key);
    // Only a cell everyone shares may say "not for everyone": on a one-person cell it would name
    // that person's health or diet data in a shared result.
    if (notForEveryone && cell?.kind === 'shared' && diners.size >= 2)
      addShared('notForEveryone', m.key);
  }
  for (const c of cells) if (!seen.has(c.key)) addShared('wrongEaters', c.key);

  // Tag `max` rules over the cells each member eats (leftovers included), per day or per week.
  const sorted = [...eaten].sort((a, b) => (order(a.meal) < order(b.meal) ? -1 : 1));
  for (const p of prepared) {
    const id = p.eater.memberId;
    for (const rule of tagMaxRules(p)) {
      const counts = new Map<string, number>();
      for (const { meal, recipe } of sorted) {
        if (!meal.eaters.includes(id) || !recipe.tags.includes(rule.subject.id)) continue;
        const period = rule.per === 'day' ? meal.date : 'week';
        const n = (counts.get(period) ?? 0) + 1;
        counts.set(period, n);
        if (n === rule.max + 1)
          addPersonal(id, { code: 'ruleMax', key: meal.key, ruleId: rule.id });
      }
    }
  }

  // Weekly cap on dishes with one of the member's `smallOk` sensitivities (ADR-035, hard).
  for (const p of prepared) {
    if (p.smallOk.size === 0) continue;
    const id = p.eater.memberId;
    const cap = p.eater.smallOkWeeklyCap ?? SMALL_OK_WEEKLY_CAP_DEFAULT;
    let n = 0;
    for (const { meal, recipe } of sorted) {
      if (!meal.eaters.includes(id) || !smallOkHit(p, recipe)) continue;
      n += 1;
      if (n === cap + 1) addPersonal(id, { code: 'smallOkCap', key: meal.key });
    }
  }

  return {
    shared,
    personal: Object.fromEntries(
      prepared.flatMap((p) => {
        const v = personal.get(p.eater.memberId);
        return v ? [[p.eater.memberId, v]] : [];
      }),
    ),
  };
}

/** `true` iff the week has no shared violation and no personal violation for anyone. */
export function isWeekValid(check: WeekCheck): boolean {
  return check.shared.length === 0 && Object.values(check.personal).every((v) => v.length === 0);
}
