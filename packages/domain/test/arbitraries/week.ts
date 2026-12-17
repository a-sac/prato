// Synthetic week fixtures shared by the week tests (033a). Not a test file itself.
import fc from 'fast-check';
import { days, input, PLAN, plannerInputArb, recipe, START } from './planner';
import { servedArb } from './servings';
import type { DayContext } from '../../src/context/types';
import { generateWeek } from '../../src/planner/generate';
import type { Eater, PlannerInput, PlannerRecipe, WeekPlanDraft } from '../../src/planner/types';
import { servingsForMeal } from '../../src/servings/serve';
import type { EaterProfile, HouseholdServing } from '../../src/servings/types';
import { defaultEater } from '../../src/week/input';
import { splitDraft } from '../../src/week/split';

export const A = 'm-a';
export const B = 'm-b';
export const MEMBER_IDS = [A, B] as const;
export { PLAN, START };

export const RECIPES: readonly PlannerRecipe[] = [
  recipe('r-001'),
  recipe('r-002', { totalMinutes: 30, tags: [] }),
  recipe('r-003', { protein: 'poultry', tags: ['packable'] }),
  recipe('r-bfast', { meals: [], tags: ['breakfast'], totalMinutes: 5, servings: 1 }),
  recipe('r-snack', { meals: [], tags: ['snack'], totalMinutes: 5, servings: 1 }),
];

/** Monday lunch: A takes a lunch box, B eats alone at home; Tuesday dinner: A is out. */
export function weekDays(): DayContext[] {
  return days([A, B], (i) =>
    i === 0
      ? { lunch: { diners: [B], lunchboxes: [A], cook: B } }
      : i === 1
        ? { dinner: { diners: [B], out: [A], cook: B } }
        : {},
  );
}

export function plannerInput(
  o: Partial<PlannerInput> = {},
  eaters?: readonly Eater[],
): PlannerInput {
  return input({
    days: weekDays(),
    eaters: eaters ?? [defaultEater(A, null), defaultEater(B, null)],
    recipes: RECIPES,
    seed: 7,
    ...o,
  });
}

export function draftOf(inp: PlannerInput): WeekPlanDraft {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(`invalid input: ${JSON.stringify(r.issues ?? [])}`);
  return r.value;
}

/** Household servings for every filled meal at the no-plan default portion. */
export function servingsOf(draft: WeekPlanDraft, inp: PlannerInput): HouseholdServing[] {
  const byId = new Map(inp.recipes.map((r) => [r.id, r]));
  return draft.meals.flatMap((m) => {
    if (m.recipeId === null) return [];
    const profiles: EaterProfile[] = m.eaters.map((memberId) => ({
      kind: 'noPlan',
      memberId,
      pref: { scale: 1 },
    }));
    const r = servingsForMeal(m, byId.get(m.recipeId) ?? null, profiles, inp.categoryOfFood);
    if (!r.ok) throw new Error(r.error);
    return r.value.map((s) => s.household);
  });
}

/** Synthetic household servings for every filled meal and eater, with arbitrary sizes. */
export const servingsArb = (draft: WeekPlanDraft): fc.Arbitrary<HouseholdServing[]> =>
  fc.tuple(
    ...draft.meals
      .filter((m) => m.recipeId !== null)
      .flatMap((m) =>
        m.eaters.map((memberId) =>
          servedArb.map((s): HouseholdServing => ({ mealKey: m.key, memberId, ...s })),
        ),
      ),
  );

/** A generated week (030 arbitraries) split into its stored documents. */
export const weekCaseArb = plannerInputArb.chain((inp) => {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error('plannerInputArb produced invalid input');
  const draft = r.value;
  return servingsArb(draft).map((servings) => ({
    inp,
    draft,
    servings,
    memberIds: inp.eaters.map((e) => e.memberId),
    ...splitDraft(draft, inp.days, servings),
  }));
});
