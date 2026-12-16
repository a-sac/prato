import type { PersonId } from '../context/types';
import { addDays, type IsoDate } from '../dates';
import type { PlanRulesContent } from '../plan-rules/types';
import { PLANNER_BOUNDS, PLANNER_QUOTAS } from '../planner/bounds';
import type { Eater, PlannerInput } from '../planner/types';
import { eaterFromPrefs } from '../prefs/eater';
import { defaultFoodPrefs } from '../prefs/validate';
import type { PersonWeekDoc, WeekDoc } from './types';

/**
 * The gate's household (032c): leftover age judged with the fridge days and freezer use the week
 * was generated with, never the current ones, so lowering fridge days later never strands a cook
 * and its leftovers (`contextDrift` prompts a regenerate instead). A doc without the snapshot
 * (stored before 032c) keeps the current rhythm.
 */
export function withRhythmSnapshot(
  household: PlannerInput['household'],
  doc: Pick<WeekDoc, 'leftoverRhythm'>,
): PlannerInput['household'] {
  const snap = doc.leftoverRhythm;
  return snap
    ? {
        ...household,
        rhythm: { ...household.rhythm, fridgeDays: snap.fridgeDays, useFreezer: snap.useFreezer },
      }
    : household;
}

/**
 * Edit-gate eaters (032c AC8): each eater's `acceptsLeftovers` from the snapshot in their own stored
 * person doc, never the current preference, so a change in Eu after generation never blocks an edit
 * of this week. No doc or no snapshot (a pre-032c doc) leaves it absent, i.e. accepts.
 */
export function withLeftoverSnapshot(
  eaters: readonly Eater[],
  persons: Readonly<Record<PersonId, Pick<PersonWeekDoc, 'eatsLeftovers'>>>,
): Eater[] {
  return eaters.map((e) => {
    const rest: Eater = { ...e };
    delete (rest as { acceptsLeftovers?: boolean }).acceptsLeftovers;
    const snap = Object.prototype.hasOwnProperty.call(persons, e.memberId)
      ? persons[e.memberId]?.eatsLeftovers
      : undefined;
    return typeof snap === 'boolean' ? { ...rest, acceptsLeftovers: snap } : rest;
  });
}

/**
 * A member as a planner eater with no stored food prefs (spec 033 AC3, 028 AC3): their active plan's
 * rules or `null`; no sensitivities, blocked dishes, excluded foods or avoided tags; default caps and
 * slots; every day a rest day until 039. Delegates to `eaterFromPrefs`, the one mapping.
 */
export function defaultEater(memberId: PersonId, rules: PlanRulesContent | null): Eater {
  return eaterFromPrefs(memberId, rules, defaultFoodPrefs(), {});
}

/**
 * `PlannerInput.recent` from stored weeks: the shared dishes eaten in the `recentDays` days before
 * `start`, in date then recipe order (capped at `PLANNER_BOUNDS.maxRecent`). Single-eater cells are
 * left out: they are one member's meals, not the household's repertoire. `alias` maps a bank ref to
 * the household copy's id (027d), so a dish tried last week is recent whether or not it was
 * adopted; an unmapped ref stays as is.
 */
export function recentFrom(
  docs: readonly Pick<WeekDoc, 'meals'>[],
  start: IsoDate,
  alias: Readonly<Record<string, string>> = {},
): PlannerInput['recent'] {
  const from = addDays(start, -PLANNER_QUOTAS.recentDays);
  const out: { recipeId: string; date: IsoDate }[] = [];
  for (const d of docs)
    for (const m of d.meals)
      if (m.kind === 'shared' && m.recipeId !== null && m.date >= from && m.date < start)
        out.push({
          recipeId: Object.hasOwn(alias, m.recipeId)
            ? (alias[m.recipeId] ?? m.recipeId)
            : m.recipeId,
          date: m.date,
        });
  out.sort((a, b) =>
    a.date !== b.date
      ? a.date < b.date
        ? -1
        : 1
      : a.recipeId < b.recipeId
        ? -1
        : a.recipeId > b.recipeId
          ? 1
          : 0,
  );
  return out.slice(-PLANNER_BOUNDS.maxRecent);
}
