import { addDays, daysBetween, weekdayOf, type IsoDate } from '../dates';
import { QUICK_MAX_MINUTES } from './bounds';
import type {
  Attendance,
  DayContext,
  HouseholdContext,
  Meal,
  MealAttendance,
  MealContext,
  PersonContext,
  PersonId,
  RecurringEvent,
  ResolvedWeek,
} from './types';

const MEALS: readonly Meal[] = ['lunch', 'dinner'];

export interface ResolveInput {
  readonly household: HouseholdContext;
  readonly memberIds: readonly PersonId[];
  readonly start: IsoDate;
  readonly own?: { readonly viewerId: PersonId; readonly context: PersonContext } | undefined;
}

function covers(m: { from: IsoDate; to: IsoDate }, date: IsoDate): boolean {
  return m.from <= date && date <= m.to;
}

/** Whether the event falls on `date` (any meal): on or after the anchor, every 1 or 2 weeks, until. */
export function occursOn(e: RecurringEvent, date: IsoDate): boolean {
  const diff = daysBetween(e.anchor, date);
  if (diff < 0 || diff % (7 * e.every) !== 0) return false;
  return e.until === undefined || date <= e.until;
}

/** The first date on or after `from` the event occurs on, or `null` when it has ended. */
export function nextOccurrence(e: RecurringEvent, from: IsoDate): IsoDate | null {
  const period = 7 * e.every;
  const diff = daysBetween(e.anchor, from);
  const date = diff <= 0 ? e.anchor : addDays(e.anchor, Math.ceil(diff / period) * period);
  return e.until === undefined || date <= e.until ? date : null;
}

function occurs(e: RecurringEvent, date: IsoDate, meal: Meal): boolean {
  return e.meal === meal && occursOn(e, date);
}

function resolveMeal(
  h: HouseholdContext,
  memberIds: readonly PersonId[],
  date: IsoDate,
  meal: Meal,
  holiday: boolean,
  away: boolean,
): MealContext {
  const weekday = weekdayOf(date);
  const attendance: Record<PersonId, MealAttendance> = {};
  const diners: PersonId[] = [];
  const lunchboxes: PersonId[] = [];
  const out: PersonId[] = [];
  const caps = new Map<PersonId, number>();
  const events = h.events.filter((e) => occurs(e, date, meal));

  for (const m of memberIds) {
    let a: MealAttendance;
    const ov = h.attendance.find((x) => x.memberId === m && x.date === date && x.meal === meal);
    const ev = events.find((e) => e.effect === 'out' && e.members.includes(m));
    if (ov) a = { value: ov.value, source: 'override' };
    else if (away) a = { value: 'out', source: 'away' };
    else if (ev) a = { value: 'out', source: 'event', eventId: ev.id };
    else {
      const p: Attendance = h.pattern[m]?.[weekday][meal] ?? 'home';
      a =
        holiday && p === 'lunchbox'
          ? { value: 'home', source: 'holiday' }
          : { value: p, source: 'pattern' };
    }
    // A lunch box only exists at lunch.
    if (meal === 'dinner' && a.value === 'lunchbox') a = { ...a, value: 'home' };
    attendance[m] = a;
    (a.value === 'home' ? diners : a.value === 'lunchbox' ? lunchboxes : out).push(m);

    let cap = Infinity;
    for (const b of h.busy) if (b.memberId === m && b.date === date) cap = Math.min(cap, b.minutes);
    for (const e of events) {
      if (e.effect === 'busy' && e.members.includes(m)) cap = Math.min(cap, e.minutes ?? 0);
    }
    caps.set(m, cap);
  }

  const capacity = h.cooking[holiday && weekday < 5 ? 5 : weekday][meal];
  const avail = (m: PersonId): number => Math.min(capacity.minutes, caps.get(m) ?? Infinity);
  let cook: PersonId | null = null;
  if (capacity.cook !== 'either' && diners.includes(capacity.cook) && avail(capacity.cook) > 0) {
    cook = capacity.cook;
  } else {
    let best = 0;
    for (const m of diners) {
      if (avail(m) > best) {
        best = avail(m);
        cook = m;
      }
    }
  }
  const minutes = cook === null ? 0 : avail(cook);
  return {
    attendance,
    diners,
    lunchboxes,
    out,
    cook,
    minutes,
    quick: diners.length > 0 && minutes <= QUICK_MAX_MINUTES,
  };
}

export function resolveWeek(input: ResolveInput): ResolvedWeek {
  const { household, memberIds, start, own } = input;
  const days: DayContext[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const holiday = household.modes.some((m) => m.kind === 'holiday' && covers(m, date));
    const away = household.modes.some((m) => m.kind === 'away' && covers(m, date));
    days.push({
      date,
      weekday: weekdayOf(date),
      holiday,
      away,
      meals: {
        lunch: resolveMeal(household, memberIds, date, 'lunch', holiday, away),
        dinner: resolveMeal(household, memberIds, date, 'dinner', holiday, away),
      },
    });
  }
  if (!own) return { days, own: null };
  const end = addDays(start, 6);
  const sick: IsoDate[] = [];
  const freeMeals: { date: IsoDate; meal: Meal }[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    if (own.context.modes.some((m) => m.kind === 'sick' && covers(m, date))) sick.push(date);
  }
  for (const m of own.context.modes) {
    if (m.kind === 'freeMeal' && m.date >= start && m.date <= end)
      freeMeals.push({ date: m.date, meal: m.meal });
  }
  freeMeals.sort((a, b) =>
    a.date === b.date ? MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal) : a.date < b.date ? -1 : 1,
  );
  return { days, own: { viewerId: own.viewerId, sick, freeMeals } };
}
