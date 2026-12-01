import type { Meal } from '../context/types';
import type { IsoDate } from '../dates';
import { FIT_EPSILON, TRACE_PORTIONS } from '../planner/bounds';
import type { SlotNeeds } from '../planner/needs';
import type {
  BucketCompliance,
  BucketStatus,
  DayCompliance,
  MealCompliance,
  MealComplianceStatus,
} from './types';

export interface ComplianceOptions {
  /** 030's fit was `unverified`: carried over as the meal status. */
  readonly unverified?: boolean;
  /** Per bucket, portions a kitchen-rounded component may sit above `band.hi` (AC4). */
  readonly slack?: readonly number[];
}

/**
 * Private compliance of one serving (AC8): `served` is per bucket, recipe plus components, after
 * rounding. Buckets the slot does not list are reported only above a trace. Neutral codes only.
 */
export function mealCompliance(
  needs: SlotNeeds | null,
  served: readonly number[],
  options: ComplianceOptions = {},
): MealCompliance {
  if (!needs) return { status: 'noSlot', buckets: [] };
  const buckets: BucketCompliance[] = [];
  needs.needs.forEach((n, b) => {
    const x = served[b] ?? 0;
    if (n.need === 0 && x < TRACE_PORTIONS) return;
    const hi = n.band.hi + (options.slack?.[b] ?? 0);
    const status: BucketStatus =
      x < n.band.lo - FIT_EPSILON ? 'below' : x > hi + FIT_EPSILON ? 'above' : 'within';
    buckets.push({ bucket: b, need: n.need, served: x, status });
  });
  // Fail closed: a non-finite amount compares false both ways and must never read as `within`.
  const status =
    options.unverified === true || buckets.some((x) => !Number.isFinite(x.served))
      ? 'unverified'
      : buckets.every((x) => x.status === 'within')
        ? 'within'
        : 'outside';
  return { status, buckets };
}

/**
 * A day's private counts (AC8). A meal in the person's own `freeMeals` (029 `ResolvedWeek.own`) is
 * `freeMeal` and never scored; `noSlot`, `unverified` and meals without compliance (no plan, no
 * recipe) are `notApplicable`.
 */
export function dayCompliance(
  meals: readonly {
    readonly date: IsoDate;
    readonly meal: Meal;
    readonly compliance: MealComplianceStatus | null;
  }[],
  freeMeals: readonly { readonly date: IsoDate; readonly meal: Meal }[],
): DayCompliance {
  const free = new Set(freeMeals.map((f) => `${f.date}:${f.meal}`));
  const out = { within: 0, outside: 0, freeMeal: 0, notApplicable: 0 };
  for (const m of meals) {
    if (free.has(`${m.date}:${m.meal}`)) out.freeMeal += 1;
    else if (m.compliance === 'within') out.within += 1;
    else if (m.compliance === 'outside') out.outside += 1;
    else out.notApplicable += 1;
  }
  return out;
}
