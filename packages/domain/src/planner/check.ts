import type { PersonId } from '../context/types';
import { daysBetween } from '../dates';
import type { CountRule } from '../plan-rules/types';
import type { PlannerRecipe } from '../recipes/types';
import { mealCells } from './cells';
import { fitFor, hardHit, prepareEaters, type PreparedEater } from './eligible';
import type {
  CheckedMeal,
  MealCell,
  PersonalViolationCode,
  PlannerInput,
  SharedViolationCode,
  Violation,
  WeekCheck,
} from './types';

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** `a` is strictly before `b`: an earlier date, or lunch then dinner on the same date. */
const earlier = (a: CheckedMeal, b: CheckedMeal): boolean =>
  a.date < b.date || (a.date === b.date && a.meal === 'lunch' && b.meal === 'dinner');

const tagMaxRules = (p: PreparedEater): readonly (CountRule & { readonly max: number })[] =>
  (p.eater.rules?.rules ?? []).filter(
    (r): r is CountRule & { readonly max: number } =>
      r.kind === 'count' && r.subject.type === 'tag' && r.max !== undefined,
  );

/**
 * The independent validator for any week or patch (CLAUDE.md rule 2) and the planner's test oracle.
 * Assumes `validatePlannerInput(input).ok`. Empty (`shared: []`, `personal: {}`) iff the week is
 * valid. Shared violations name a cell only; anything about one member's diet or health is under
 * `personal[memberId]` (servers return `personal[viewer]`).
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
      continue;
    }
    const recipe = recipes.get(m.recipeId);
    if (!recipe) {
      addShared('unknownRecipe', m.key);
      continue;
    }
    eaten.push({ meal: m, recipe });

    const leftover = m.leftoverOf !== null;
    if (m.leftoverOf !== null) {
      const src = firstByKey.get(m.leftoverOf);
      if (
        !src ||
        !earlier(src, m) ||
        src.recipeId !== m.recipeId ||
        daysBetween(src.date, m.date) > input.household.rhythm.fridgeDays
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
    if ((cell?.packable ?? m.kind === 'lunchbox') && !recipe.tags.includes('packable'))
      addShared('notPackable', m.key);

    let notForEveryone = false;
    for (const id of new Set(m.eaters)) {
      const p = preparedById.get(id);
      if (!p) continue;
      const hit = hardHit(p, recipe);
      if (hit) {
        notForEveryone = true;
        addPersonal(id, { code: hit, key: m.key });
      }
      const fit = fitFor(p, recipe, m.date, m.meal);
      if (fit && !fit.ok) addPersonal(id, { code: 'excess', key: m.key });
    }
    if (notForEveryone) addShared('notForEveryone', m.key);
  }
  for (const c of cells) if (!seen.has(c.key)) addShared('wrongEaters', c.key);

  // Tag `max` rules over the cells each member eats, per day or per week.
  const order = (x: CheckedMeal) => `${x.date}:${x.meal === 'lunch' ? '0' : '1'}:${x.key}`;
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
