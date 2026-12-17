import type { Attendance, DayContext, Meal, PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import { projectForViewer, visibleFacets, type FacetMap } from '../household/visibility';
import { mealCells } from '../planner/cells';
import type { CellKind, PlannedMeal } from '../planner/types';
import { weekStatus } from './approval';
import { withoutPastDays } from './split';
import type {
  LeftoverRhythm,
  PersonalMealView,
  PersonWeekDoc,
  WeekDoc,
  WeekMealView,
  WeekMember,
  WeekView,
} from './types';

const MEALS: readonly Meal[] = ['lunch', 'dinner'];

/**
 * 012b facets of a 030 cell (spec 033 AC6): a shared cell is household data; on another member's
 * individual cell or lunch box, what they eat (dish, leftover, reasons, batch, unfilled code) is
 * `mealName`, while who, when and how long stay household data.
 */
export function plannedMealFacetMap(kind: CellKind): FacetMap<PlannedMeal> {
  const dish = kind === 'shared' ? 'household' : 'mealName';
  return {
    key: 'household',
    date: 'household',
    meal: 'household',
    kind: 'household',
    eaters: 'household',
    cook: 'household',
    minutes: 'household',
    recipeId: dish,
    leftoverOf: dish,
    cooksFor: dish,
    why: dish,
    unfilled: dish,
  };
}

/**
 * The week as `viewer` may see it (spec 033 AC5/AC6). Cells are projected per subject with the
 * subject's own sharing prefs; personal meals and household servings come only from the viewer's
 * own documents, so no other member's personal meals, private servings or `ruleShort` can appear;
 * `relaxed` likewise reads the viewer's own person doc only (028e2).
 * `ownPerson` must be the viewer's own person doc (or `null` when none is stored).
 */
export function weekViewFor(
  viewer: PersonId,
  doc: WeekDoc,
  ownPerson: Pick<PersonWeekDoc, 'meals' | 'relaxed'> | null,
  members: readonly WeekMember[],
): WeekView {
  const memberIds = members.map((m) => m.id);
  const byId = new Map(members.map((m) => [m.id, m]));
  const status = weekStatus(doc, memberIds);
  const visibleOf = (m: WeekDoc['meals'][number]) => {
    const subject = m.kind === 'shared' ? viewer : (m.eaters[0] ?? '');
    const sharing = byId.get(subject)?.sharing;
    return sharing ? visibleFacets(viewer, subject, sharing) : [];
  };
  // Cells whose dish the viewer may not see: a link to one (leftover of, cooked for) would reveal
  // that dish through the linking cell's recipe, so such links are cut from every projected cell.
  // 032e: a meal ahead (next week) counts too: a shared cook's `cooksFor` may name one.
  const hidden = new Set(
    [...doc.meals, ...(doc.ahead ?? [])]
      .filter((m) => !visibleOf(m).includes('mealName'))
      .map((m) => m.key),
  );
  const meals = doc.meals.map((m): WeekMealView => {
    const v = projectForViewer(m, plannedMealFacetMap(m.kind), visibleOf(m)) as WeekMealView;
    return {
      ...v,
      // A `leftover` reason without a visible source would still point at the hidden cell.
      ...(v.leftoverOf !== undefined && v.leftoverOf !== null && hidden.has(v.leftoverOf)
        ? {
            leftoverOf: null,
            ...(v.why === undefined ? {} : { why: v.why.filter((w) => w !== 'leftover') }),
          }
        : {}),
      ...(v.cooksFor === undefined ? {} : { cooksFor: v.cooksFor.filter((k) => !hidden.has(k)) }),
    };
  });
  // 032e: the origins of carried leftovers the viewer sees (a cut link names nothing).
  const linked = new Set(meals.flatMap((m) => (m.leftoverOf ? [m.leftoverOf] : [])));
  const carried = (doc.carryIn ?? [])
    .filter((r) => linked.has(r.key))
    .map((r) => ({ key: r.key, date: r.date, meal: r.meal }));
  const weekKeys = new Set(doc.meals.map((m) => m.key));
  const mine = (ownPerson?.meals ?? []).map((m): PersonalMealView => ({
    key: m.key,
    date: m.date,
    slot: m.slot,
    recipeId: m.recipeId,
    foodIds: m.items.flatMap((i) => (i.foodId === null ? [] : [i.foodId])),
    ...(m.unfilled === undefined ? {} : { unfilled: m.unfilled }),
  }));
  return {
    start: doc.start,
    status,
    members: members.map((m) => ({
      id: m.id,
      displayName: m.displayName,
      isSelf: m.id === viewer,
      approved: doc.approvedBy.includes(m.id),
    })),
    listReady: status === 'aprovada',
    // 028e2 (ADR-110): the viewer's own codes (shared cells and their own), never the week's, which
    // also count the other member's cells; none stored (no doc, or one from before) is not relaxed.
    relaxed: (ownPerson?.relaxed ?? []).length > 0,
    meals,
    ...(carried.length > 0 ? { carried } : {}),
    guests: doc.guests ?? [],
    // The week's own meals only: servings of meals ahead (032e) belong to next week's view.
    mine: {
      meals: mine,
      servings: doc.servings.filter((s) => s.memberId === viewer && weekKeys.has(s.mealKey)),
    },
  };
}

/**
 * Attendance per `${date}:${meal}` and member, derived from the stored cells (spec 033 AC8): in a
 * lunch box = `lunchbox`, in a shared or individual cell = `home`, in none = `out` (029 `out`, or
 * a past day). Every day of the doc and both meals are present.
 */
export function attendanceOf(
  doc: Pick<WeekDoc, 'days' | 'meals'>,
  memberIds: readonly PersonId[],
): Readonly<Record<string, Readonly<Record<PersonId, Attendance>>>> {
  const out: Record<string, Record<PersonId, Attendance>> = {};
  for (const d of doc.days)
    for (const meal of MEALS) {
      const cells = doc.meals.filter((m) => m.date === d.date && m.meal === meal);
      const row: Record<PersonId, Attendance> = {};
      for (const id of memberIds) {
        const own = cells.filter((c) => c.eaters.includes(id));
        row[id] = own.some((c) => c.kind === 'lunchbox')
          ? 'lunchbox'
          : own.length > 0
            ? 'home'
            : 'out';
      }
      out[`${d.date}:${meal}`] = row;
    }
  return out;
}

const cellSignature = (days: readonly DayContext[], today: IsoDate): string[] =>
  mealCells(withoutPastDays(days, today))
    .map((c) => `${c.key}|${[...c.eaters].sort().join(',')}`)
    .sort();

/**
 * True when the household routine changed after the week was generated (spec 033 AC5): from
 * `today` on, the cells of `currentDays` differ from the stored ones in keys or eaters, or (032c)
 * the current fridge days or freezer use differ from the week's `leftoverRhythm` snapshot (a doc
 * without one, stored before 032c, never drifts on it). Minutes and cooks are not drift (the week
 * stays valid; 029c edits are shown, not re-planned).
 */
export function contextDrift(
  doc: Pick<WeekDoc, 'days' | 'leftoverRhythm'>,
  currentDays: readonly DayContext[],
  today: IsoDate,
  currentRhythm?: LeftoverRhythm,
): boolean {
  const snap = doc.leftoverRhythm;
  if (
    snap &&
    currentRhythm &&
    (snap.fridgeDays !== currentRhythm.fridgeDays || snap.useFreezer !== currentRhythm.useFreezer)
  )
    return true;
  const a = cellSignature(doc.days, today);
  const b = cellSignature(currentDays, today);
  return a.length !== b.length || a.some((x, i) => x !== b[i]);
}
