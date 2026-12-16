import fc from 'fast-check';
import {
  AVOIDABLE_TAGS,
  CHOOSABLE_SLOTS,
  ONBOARDING_STATUSES,
  ONBOARDING_STEPS,
  TASTE_RATINGS,
  type FoodPrefs,
  type FoodPrefsOp,
  type ValidFoodPrefs,
} from '../../src/prefs/types';
import { defaultFoodPrefs, loadFoodPrefs } from '../../src/prefs/validate';
import { bankRef } from '../../src/recipes/pool';
import { SENSITIVITIES, SENSITIVITY_LEVELS } from '../../src/sensitivities';
import { FOOD_IDS } from './planner';

/** Synthetic household recipe ids (uuid shape) and bank ids. */
export const HOUSE_IDS = Array.from(
  { length: 6 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
);
export const BANK_IDS = ['idea-a', 'idea-b', 'idea-c', 'idea-d'];
export const REFS = [...HOUSE_IDS, ...BANK_IDS.map(bankRef)];
/** Foods the ops accept: the synthetic catalog plus `f-unknown` (in recipes, not in the catalog). */
export const isFood = (id: string): boolean => FOOD_IDS.includes(id);

const levelArb = fc.constantFrom(...SENSITIVITY_LEVELS);

/** Brands a test doc through the real read path (`loadFoodPrefs`); throws if it is invalid. */
export function asValid(p: FoodPrefs): ValidFoodPrefs {
  const r = loadFoodPrefs(p);
  if (!r.ok) throw new Error(`invalid test prefs: ${JSON.stringify(r.issues)}`);
  return r.value;
}

export const sensitivitiesArb: fc.Arbitrary<FoodPrefs['sensitivities']> = fc
  .subarray([...SENSITIVITIES])
  .chain((ids) =>
    fc.tuple(
      ...ids.map((id) =>
        fc.record({
          id: fc.constant(id),
          level:
            id === 'lactose' ? fc.constantFrom('strict' as const, 'smallOk' as const) : levelArb,
        }),
      ),
    ),
  );

export const foodPrefsArb: fc.Arbitrary<ValidFoodPrefs> = fc
  .record({
    v: fc.constant(1 as const),
    sensitivities: sensitivitiesArb,
    excludedFoodIds: fc.subarray([...FOOD_IDS].sort()),
    smallOkWeeklyCap: fc.option(fc.integer({ min: 0, max: 7 }), { nil: null }),
    avoidTags: fc.subarray([...AVOIDABLE_TAGS]),
    personalSlots: fc.option(fc.subarray([...CHOOSABLE_SLOTS]), { nil: null }),
    taste: fc.dictionary(fc.constantFrom(...REFS), fc.constantFrom(...TASTE_RATINGS), {
      maxKeys: REFS.length,
    }),
    onboarding: fc.record({
      status: fc.constantFrom(...ONBOARDING_STATUSES),
      done: fc.subarray([...ONBOARDING_STEPS]),
    }),
  })
  .map(asValid);

/** Sensitivities a dense cap run marks `smallOk`, and the pool its recipes' `contains` come from. */
export const SMALL_OK_POOL = ['gluten', 'eggs', 'milk', 'lactose'] as const;

/**
 * Prefs that make the weekly `smallOk` cap bind (P4 dense): 1–3 `smallOk` ids from
 * `SMALL_OK_POOL`, no hard level, at most one excluded food, a cap of 0–3 or the default.
 */
export const denseCapPrefsArb: fc.Arbitrary<ValidFoodPrefs> = fc
  .record({
    small: fc.subarray([...SMALL_OK_POOL], { minLength: 1, maxLength: 3 }),
    excluded: fc.subarray([...FOOD_IDS].sort(), { maxLength: 1 }),
    cap: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
    personalSlots: fc.option(fc.subarray([...CHOOSABLE_SLOTS]), { nil: null }),
  })
  .map(({ small, excluded, cap, personalSlots }) =>
    asValid({
      ...defaultFoodPrefs(),
      sensitivities: SENSITIVITIES.filter((id) => (small as string[]).includes(id)).map((id) => ({
        id,
        level: 'smallOk' as const,
      })),
      excludedFoodIds: excluded,
      smallOkWeeklyCap: cap,
      personalSlots,
    }),
  );

/** Ops that are each valid on their own (lactose never `allergy`, foods from the catalog). */
export const opArb: fc.Arbitrary<FoodPrefsOp> = fc.oneof(
  fc.constantFrom(...SENSITIVITIES).chain((id) =>
    fc.record({
      op: fc.constant('setSensitivity' as const),
      id: fc.constant(id),
      level: fc.option(
        id === 'lactose' ? fc.constantFrom('strict' as const, 'smallOk' as const) : levelArb,
        { nil: null },
      ),
    }),
  ),
  fc.record({
    op: fc.constant('setExcludedFood' as const),
    foodId: fc.constantFrom(...FOOD_IDS),
    excluded: fc.boolean(),
  }),
  fc.record({
    op: fc.constant('setSmallOkCap' as const),
    cap: fc.option(fc.integer({ min: 0, max: 7 }), { nil: null }),
  }),
  fc.record({
    op: fc.constant('setAvoidTag' as const),
    tag: fc.constantFrom(...AVOIDABLE_TAGS),
    avoid: fc.boolean(),
  }),
  fc.record({
    op: fc.constant('setPersonalSlots' as const),
    slots: fc.option(fc.subarray([...CHOOSABLE_SLOTS]), { nil: null }),
  }),
  fc.record({
    op: fc.constant('rate' as const),
    ref: fc.constantFrom(...REFS),
    rating: fc.option(fc.constantFrom(...TASTE_RATINGS), { nil: null }),
  }),
  fc.record({
    op: fc.constant('setStep' as const),
    step: fc.constantFrom(...ONBOARDING_STEPS),
    done: fc.boolean(),
  }),
  fc.record({
    op: fc.constant('setOnboarding' as const),
    status: fc.constantFrom(...ONBOARDING_STATUSES),
  }),
);

/** The key an op sets: ops on different keys commute. */
export function opKey(o: FoodPrefsOp): string {
  switch (o.op) {
    case 'setSensitivity':
      return `s:${o.id}`;
    case 'setExcludedFood':
      return `f:${o.foodId}`;
    case 'setAvoidTag':
      return `a:${o.tag}`;
    case 'rate':
      return `r:${o.ref}`;
    case 'setStep':
      return `step:${o.step}`;
    default:
      return o.op;
  }
}
