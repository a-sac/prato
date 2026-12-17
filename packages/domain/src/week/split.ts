import type { DayContext, MealContext, PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import type {
  CarryRoot,
  CheckedMeal,
  CheckedPersonalMeal,
  PersonalMeal,
  PlannedMeal,
  Serving,
  WeekPlanDraft,
} from '../planner/types';
import type { HouseholdServing } from '../servings/types';
import { type LeftoverRhythm, WEEK_DOC_VERSION, type PersonWeekDoc, type WeekDoc } from './types';

// Field-by-field copies: a stored doc only ever holds the fields its type names, so nothing extra
// (a plan string, a private reason) can ride along into the household row.

function plannedMeal(m: PlannedMeal): PlannedMeal {
  return {
    key: m.key,
    date: m.date,
    meal: m.meal,
    kind: m.kind,
    eaters: [...m.eaters],
    cook: m.cook,
    minutes: m.minutes,
    recipeId: m.recipeId,
    leftoverOf: m.leftoverOf,
    cooksFor: [...m.cooksFor],
    why: [...m.why],
    ...(m.unfilled === undefined ? {} : { unfilled: m.unfilled }),
  };
}

function carryRoot(c: CarryRoot): CarryRoot {
  return {
    key: c.key,
    date: c.date,
    meal: c.meal,
    eaters: [...c.eaters],
    recipeId: c.recipeId,
    ...(c.aheadEaters ? { aheadEaters: [...c.aheadEaters] } : {}),
  };
}

function householdServing(s: HouseholdServing): HouseholdServing {
  return {
    mealKey: s.mealKey,
    memberId: s.memberId,
    scale: s.scale,
    components: s.components.map((c) => ({ foodId: c.foodId, qty: c.qty, unit: c.unit })),
  };
}

function personalMeal(m: PersonalMeal): PersonalMeal {
  return {
    key: m.key,
    date: m.date,
    slot: m.slot,
    recipeId: m.recipeId,
    scale: m.scale,
    items: m.items.map((i) => ({
      groupId: i.groupId,
      equivalent: i.equivalent,
      foodId: i.foodId,
      portions: i.portions,
      grams: i.grams,
    })),
    gaps: m.gaps.map((g) => ({ bucket: g.bucket, portions: g.portions })),
    fit: m.fit,
    why: [...m.why],
    ...(m.unfilled === undefined ? {} : { unfilled: m.unfilled }),
  };
}

function serving(s: Serving): Serving {
  return {
    key: s.key,
    scale: s.scale,
    gaps: s.gaps.map((g) => ({ bucket: g.bucket, portions: g.portions })),
    fit: s.fit,
    why: [...s.why],
  };
}

/**
 * The `stats` the household row stores (028e2, ADR-110): neutral, since week-wide counts include
 * each member's own cells. Nothing reads them; the field stays for the stored shape.
 */
export const NEUTRAL_STATS: WeekDoc['stats'] = { cells: 0, filled: 0, known: 0, newDistinct: 0 };

/**
 * A generated draft split into what is stored (ADR-067): the household doc (resolved `days`, 030
 * cells, household servings, no approvals yet) and one person doc per member in `draft.personal`
 * (personal meals, private servings, `ruleShort`). `days` are the planner input's days.
 * `eatsLeftovers` (032c) is each member's preference at generation, snapshotted in their own doc;
 * `leftoverRhythm` (032c) the household's fridge days and freezer use, snapshotted in the week.
 * 032e: the draft's meals ahead are stored as `ahead`, and `carryIn` (the week before's cooks this
 * week's carried leftovers come from) as a snapshot; both only when not empty.
 */
export function splitDraft(
  draft: WeekPlanDraft,
  days: readonly DayContext[],
  servings: readonly HouseholdServing[],
  eatsLeftovers: Readonly<Record<PersonId, boolean>> = {},
  leftoverRhythm?: LeftoverRhythm,
  carryIn: readonly CarryRoot[] = [],
): { household: WeekDoc; persons: Record<PersonId, PersonWeekDoc> } {
  const household: WeekDoc = {
    v: WEEK_DOC_VERSION,
    start: draft.start,
    seed: draft.seed,
    days: days.map((d) => ({
      date: d.date,
      weekday: d.weekday,
      holiday: d.holiday,
      away: d.away,
      meals: { lunch: mealContext(d.meals.lunch), dinner: mealContext(d.meals.dinner) },
    })),
    meals: draft.meals.map(plannedMeal),
    servings: servings.map(householdServing),
    // Household-wide codes and counts are judged on every cell, a member's own cells included, so
    // the shared row keeps neither (028e2, ADR-110): each member reads their own `relaxed`.
    relaxed: [],
    stats: { ...NEUTRAL_STATS },
    approvedBy: [],
    approvedAt: null,
    ...(draft.ahead && draft.ahead.length > 0 ? { ahead: draft.ahead.map(plannedMeal) } : {}),
    ...(carryIn.length > 0 ? { carryIn: carryIn.map(carryRoot) } : {}),
    ...(leftoverRhythm
      ? {
          leftoverRhythm: {
            fridgeDays: leftoverRhythm.fridgeDays,
            useFreezer: leftoverRhythm.useFreezer,
          },
        }
      : {}),
  };
  const persons: Record<PersonId, PersonWeekDoc> = {};
  for (const [id, p] of Object.entries(draft.personal)) {
    const accepts = Object.prototype.hasOwnProperty.call(eatsLeftovers, id)
      ? eatsLeftovers[id]
      : undefined;
    persons[id] = {
      v: WEEK_DOC_VERSION,
      meals: p.meals.map(personalMeal),
      servings: p.servings.map(serving),
      ruleShort: [...p.ruleShort],
      ...(typeof accepts === 'boolean' ? { eatsLeftovers: accepts } : {}),
      relaxed: [...p.relaxed],
    };
  }
  return { household, persons };
}

function mealContext(m: MealContext): MealContext {
  const attendance: Record<PersonId, MealContext['attendance'][PersonId]> = {};
  for (const [id, a] of Object.entries(m.attendance))
    attendance[id] =
      a.eventId === undefined
        ? { value: a.value, source: a.source }
        : { value: a.value, source: a.source, eventId: a.eventId };
  return {
    attendance,
    diners: [...m.diners],
    lunchboxes: [...m.lunchboxes],
    out: [...m.out],
    cook: m.cook,
    minutes: m.minutes,
    quick: m.quick,
  };
}

/**
 * The stored docs as `checkAll` arguments: `checkAll(...forCheck(doc, persons), input)`. The meals
 * ahead (032e) are judged with the week; pass `input.carryIn` from the doc's `carryIn`.
 */
export function forCheck(
  doc: Pick<WeekDoc, 'meals' | 'ahead'>,
  persons: Readonly<Record<PersonId, Pick<PersonWeekDoc, 'meals'>>>,
): readonly [
  { readonly meals: readonly CheckedMeal[]; readonly ahead?: readonly CheckedMeal[] },
  Readonly<Record<PersonId, readonly CheckedPersonalMeal[]>>,
] {
  const personal: Record<PersonId, readonly CheckedPersonalMeal[]> = {};
  for (const [id, p] of Object.entries(persons)) personal[id] = p.meals;
  return [doc.ahead ? { meals: doc.meals, ahead: doc.ahead } : { meals: doc.meals }, personal];
}

/**
 * This week planned from today (spec 033 AC2): days before `today` keep their date but nobody eats
 * at home or takes a lunch box, so `mealCells` gives them no cell. Later days are unchanged.
 */
export function withoutPastDays(days: readonly DayContext[], today: IsoDate): DayContext[] {
  const past = (m: MealContext): MealContext => ({
    ...m,
    diners: [],
    lunchboxes: [],
    out: [...m.out, ...m.diners, ...m.lunchboxes],
    cook: null,
  });
  return days.map((d) =>
    d.date >= today
      ? d
      : { ...d, meals: { lunch: past(d.meals.lunch), dinner: past(d.meals.dinner) } },
  );
}

/** Personal meals from `today` on (spec 033 AC2). */
export function dropPastPersonal<T extends { readonly date: IsoDate }>(
  meals: readonly T[],
  today: IsoDate,
): T[] {
  return meals.filter((m) => m.date >= today);
}
