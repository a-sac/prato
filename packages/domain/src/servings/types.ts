import type { PersonId } from '../context/types';
import type { DayType, PlanRulesContent } from '../plan-rules/types';
import type { IngredientUnit } from '../recipes/types';
import type { Serving } from '../planner/types';

/** A person's usual portion when they have no plan (031b persists it): a `PORTION_SCALE` value in [0.5, 2]. */
export interface PortionPref {
  readonly scale: number;
}

/**
 * Who eats a serving and what sizes it. A person with a plan brings 030's private `Serving` (the
 * scale is never re-chosen here); a person without one brings only a portion preference and never
 * has diet data computed (ADR-018).
 */
export type EaterProfile =
  | {
      readonly kind: 'plan';
      readonly memberId: PersonId;
      readonly rules: PlanRulesContent;
      /** `'rest'` until 039. */
      readonly dayType: DayType;
      /**
       * Food ids never used as a personal component: excluded foods plus foods that hit any of the
       * person's sensitivities or have no allergen entry (see `componentAvoid`).
       */
      readonly avoid: readonly string[];
      readonly serving: Serving;
    }
  | { readonly kind: 'noPlan'; readonly memberId: PersonId; readonly pref: PortionPref };

/** One personal component: extra grams of a plan equivalent's food, for one eater only. */
export interface Component {
  readonly foodId: string;
  readonly qty: number;
  readonly unit: IngredientUnit;
}

/**
 * The household part of a serving: what the cook needs. No diet field exists here by type: no
 * bucket, portion, day type, reason or compliance (012b facets via `servingFacetMap`).
 */
export interface HouseholdServing {
  readonly mealKey: string;
  readonly memberId: PersonId;
  readonly scale: number;
  readonly components: readonly Component[];
}

export const BUCKET_STATUSES = ['below', 'within', 'above'] as const;
export type BucketStatus = (typeof BUCKET_STATUSES)[number];

export const MEAL_COMPLIANCE_STATUSES = ['within', 'outside', 'noSlot', 'unverified'] as const;
export type MealComplianceStatus = (typeof MEAL_COMPLIANCE_STATUSES)[number];

export interface BucketCompliance {
  readonly bucket: number;
  readonly need: number;
  readonly served: number;
  readonly status: BucketStatus;
}

/** Private, computed on read and never stored. Neutral codes only (safety 6). */
export interface MealCompliance {
  readonly status: MealComplianceStatus;
  readonly buckets: readonly BucketCompliance[];
}

export interface DayCompliance {
  readonly within: number;
  readonly outside: number;
  readonly freeMeal: number;
  readonly notApplicable: number;
}

/**
 * The private part of a serving (diet data): only for eaters with a plan. Visible to the other
 * member only if the subject shares that category (ADR-033), through `privateServingFacetMap`.
 */
export interface PrivateServing {
  readonly memberId: PersonId;
  readonly dayType: DayType;
  /** Recipe portions eaten per bucket (`scale · r`), in bucket order. */
  readonly portions: readonly number[];
  /** The bucket and portions of each component, parallel to `HouseholdServing.components`. */
  readonly componentBuckets: readonly { readonly bucket: number; readonly portions: number }[];
  /** Plan-fit status only (`goals`, ADR-034). */
  readonly compliance: MealComplianceStatus;
  /** Per-bucket need and served portions: plan structure (`plan`, ADR-033), never under `goals`. */
  readonly complianceBuckets: readonly BucketCompliance[];
}

export interface MealServing {
  readonly household: HouseholdServing;
  readonly private: PrivateServing | null;
}

/** ADR-017 issue codes for `validateEaterProfile`. */
export const SERVING_ISSUE_CODES = ['outOfBounds', 'badStep', 'notFinite', 'keyMismatch'] as const;
export type ServingIssueCode = (typeof SERVING_ISSUE_CODES)[number];
