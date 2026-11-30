import fc from 'fast-check';
import { addDays } from '../../src/dates';
import { SLOT_ORDER } from '../../src/plan-rules/types';
import {
  DOSE_UNITS,
  SUPPLEMENT_BOUNDS,
  type Supplement,
  type SupplementLog,
  type SupplementSpec,
} from '../../src/supplements';

export const TODAY = '2027-06-15';
export const supDateArb = fc.integer({ min: -12, max: 4 }).map((n) => addDays(TODAY, n));

const doseArb = fc.constantFrom(...DOSE_UNITS).chain((unit) => {
  const b = SUPPLEMENT_BOUNDS.dose[unit];
  const steps = Math.min(Math.round(b.max / b.step), 1000);
  return fc
    .integer({ min: 1, max: steps })
    .map((k) => ({ amount: Number((k * b.step).toPrecision(12)), unit }));
});

const timingArb = fc.oneof(
  fc
    .constantFrom('wakeUp', 'preWorkout', 'postWorkout', 'bedtime', 'anytime' as const)
    .map((at) => ({ at })),
  fc
    .constantFrom(...SLOT_ORDER.filter((s) => s !== 'preWorkout' && s !== 'postWorkout'))
    .map((slot) => ({
      at: 'withMeal' as const,
      slot,
    })),
);

const frequencyArb = fc.oneof(
  fc
    .constantFrom('daily', 'trainingDays', 'restDays', 'asNeeded' as const)
    .map((kind) => ({ kind })),
  fc
    .uniqueArray(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 6 })
    .map((d) => ({ kind: 'weekdays' as const, days: [...d].sort((a, b) => a - b) })),
);

export const validSpecArb: fc.Arbitrary<SupplementSpec> = fc
  .record(
    {
      name: fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,30}$/),
      dose: doseArb,
      timing: timingArb,
      frequency: frequencyArb,
      notes: fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,50}$/),
    },
    { requiredKeys: ['name', 'timing', 'frequency'] },
  )
  .map((s) => s as unknown as SupplementSpec);

/** A list with distinct ids; names get a unique suffix so active items never collide. */
export const itemsArb: fc.Arbitrary<Supplement[]> = fc
  .array(
    fc.record({
      spec: validSpecArb,
      source: fc.constantFrom('dietitian', 'otherProfessional', 'self' as const),
      stoppedOn: fc.option(supDateArb, { nil: null }),
    }),
    { maxLength: 8 },
  )
  .map((xs) =>
    xs.map((x, i) => ({
      id: `s-${String(i)}`,
      spec: { ...x.spec, name: `${x.spec.name} n${String(i)}` },
      source: x.source,
      stoppedOn: x.stoppedOn,
    })),
  );

export const logsArb = (items: readonly Supplement[]): fc.Arbitrary<SupplementLog[]> =>
  items.length === 0
    ? fc.constant([])
    : fc.array(
        fc.record({
          supplementId: fc.constantFrom(...items.map((s) => s.id)),
          date: supDateArb,
          status: fc.constantFrom('taken', 'skipped' as const),
        }),
        { maxLength: 8 },
      );
