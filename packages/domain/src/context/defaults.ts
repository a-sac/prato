import type {
  Capacity,
  HouseholdContext,
  Meal,
  PersonContext,
  PersonId,
  WeekCooking,
  WeekPattern,
} from './types';

function cap(minutes: number): Record<Meal, Capacity> {
  return { lunch: { cook: 'either', minutes }, dinner: { cook: 'either', minutes } };
}

export function defaultHouseholdContext(memberIds: readonly PersonId[]): HouseholdContext {
  const cooking: WeekCooking = [cap(30), cap(30), cap(30), cap(30), cap(30), cap(60), cap(60)];
  const home = (): WeekPattern =>
    [0, 1, 2, 3, 4, 5, 6].map(() => ({ lunch: 'home', dinner: 'home' })) as unknown as WeekPattern;
  const pattern: Record<PersonId, WeekPattern> = {};
  for (const id of memberIds) pattern[id] = home();
  return {
    v: 1,
    equipment: [],
    rhythm: { kind: 'everyMeal', batchDays: [], fridgeDays: 3, useFreezer: false },
    cooking,
    pattern,
    attendance: [],
    busy: [],
    modes: [],
    events: [],
  };
}

export function defaultPersonContext(): PersonContext {
  return { v: 1, modes: [] };
}
