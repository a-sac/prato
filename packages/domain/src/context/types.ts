import type { IsoDate } from '../dates';

export type PersonId = string;
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type Meal = 'lunch' | 'dinner';
export type Attendance = 'home' | 'out' | 'lunchbox';

export const EQUIPMENT = [
  'oven',
  'microwave',
  'airFryer',
  'bimby',
  'pressureCooker',
  'slowCooker',
  'blender',
  'grill',
  'freezer',
] as const;
export type Equipment = (typeof EQUIPMENT)[number];

export interface CookingRhythm {
  readonly kind: 'everyMeal' | 'cookOnceEatTwice' | 'everyFewDays' | 'batch';
  readonly batchDays: readonly Weekday[];
  readonly fridgeDays: number;
  readonly useFreezer: boolean;
}

export interface Capacity {
  readonly cook: string;
  readonly minutes: number;
}

export type WeekCooking = readonly [
  Record<Meal, Capacity>,
  Record<Meal, Capacity>,
  Record<Meal, Capacity>,
  Record<Meal, Capacity>,
  Record<Meal, Capacity>,
  Record<Meal, Capacity>,
  Record<Meal, Capacity>,
];

export type WeekPattern = readonly [
  Record<Meal, Attendance>,
  Record<Meal, Attendance>,
  Record<Meal, Attendance>,
  Record<Meal, Attendance>,
  Record<Meal, Attendance>,
  Record<Meal, Attendance>,
  Record<Meal, Attendance>,
];

export interface RecurringEvent {
  readonly id: string;
  readonly label: string;
  readonly anchor: IsoDate;
  readonly every: 1 | 2;
  readonly until?: IsoDate;
  readonly meal: Meal;
  readonly members: readonly PersonId[];
  readonly effect: 'out' | 'busy';
  readonly minutes?: number;
}

export interface HouseholdMode {
  readonly id: string;
  readonly kind: 'holiday' | 'away';
  readonly from: IsoDate;
  readonly to: IsoDate;
}

/** Household shopping settings (064). Absent on a document means unset. */
export interface ShoppingSettings {
  readonly budgetCents: number | null;
  readonly mainStoreId: string | null;
}

/** How many new recipes a week the household wants (028d). Absent on a document = `balanced`. */
export const NOVELTY_LEVELS = ['none', 'usual', 'balanced', 'adventurous'] as const;
export type NoveltyLevel = (typeof NOVELTY_LEVELS)[number];

export interface HouseholdContext {
  readonly v: 1;
  readonly equipment: readonly Equipment[];
  readonly rhythm: CookingRhythm;
  readonly cooking: WeekCooking;
  readonly pattern: Readonly<Record<PersonId, WeekPattern>>;
  readonly attendance: readonly {
    readonly memberId: PersonId;
    readonly date: IsoDate;
    readonly meal: Meal;
    readonly value: Attendance;
  }[];
  readonly busy: readonly {
    readonly memberId: PersonId;
    readonly date: IsoDate;
    readonly minutes: number;
  }[];
  readonly modes: readonly HouseholdMode[];
  readonly events: readonly RecurringEvent[];
  readonly shopping?: ShoppingSettings;
  readonly novelty?: NoveltyLevel;
}

export type PrivateMode =
  | { readonly id: string; readonly kind: 'sick'; readonly from: IsoDate; readonly to: IsoDate }
  | { readonly id: string; readonly kind: 'freeMeal'; readonly date: IsoDate; readonly meal: Meal };

export interface PersonContext {
  readonly v: 1;
  readonly modes: readonly PrivateMode[];
}

export type AttendanceSource = 'override' | 'away' | 'event' | 'pattern' | 'holiday';

export interface MealAttendance {
  readonly value: Attendance;
  readonly source: AttendanceSource;
  readonly eventId?: string;
}

export interface MealContext {
  readonly attendance: Readonly<Record<PersonId, MealAttendance>>;
  readonly diners: readonly PersonId[];
  readonly lunchboxes: readonly PersonId[];
  readonly out: readonly PersonId[];
  readonly cook: PersonId | null;
  readonly minutes: number;
  readonly quick: boolean;
}

export interface DayContext {
  readonly date: IsoDate;
  readonly weekday: Weekday;
  readonly holiday: boolean;
  readonly away: boolean;
  readonly meals: Readonly<Record<Meal, MealContext>>;
}

export interface ResolvedWeek {
  readonly days: readonly DayContext[];
  readonly own: {
    readonly viewerId: PersonId;
    readonly sick: readonly IsoDate[];
    readonly freeMeals: readonly { readonly date: IsoDate; readonly meal: Meal }[];
  } | null;
}
