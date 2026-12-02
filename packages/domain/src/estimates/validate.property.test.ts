import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { entriesArb, profileArb, RUNS, TODAY } from '../../test/arbitraries/estimates';
import { estimateTargets } from './estimate';
import type { EstimateProfile, Measurement } from './types';
import { validateEstimateProfile, validateMeasurement } from './validate';

const OPTS = { numRuns: RUNS, seed: 25_008 } as const;

type Fault<T> = readonly [string, (x: T) => T];
const profileFaults: readonly Fault<EstimateProfile>[] = [
  ['outOfBounds@sex', (p) => ({ ...p, sex: '§x' as never })],
  ['outOfBounds@birthYear', (p) => ({ ...p, birthYear: 2010 })],
  ['badStep@birthYear', (p) => ({ ...p, birthYear: p.birthYear + 0.5 })],
  ['notFinite@heightCm', (p) => ({ ...p, heightCm: Number.POSITIVE_INFINITY })],
  ['outOfBounds@heightCm', (p) => ({ ...p, heightCm: 231 })],
  ['badStep@heightCm', (p) => ({ ...p, heightCm: 170.3 })],
  ['outOfBounds@dailyActivity', (p) => ({ ...p, dailyActivity: '§x' as never })],
  ['outOfBounds@trainingDaysPerWeek', (p) => ({ ...p, trainingDaysPerWeek: 9 })],
  [
    'inconsistent@trainingDaysPerWeek',
    (p) => ({ ...p, trainingDaysPerWeek: p.trainingDay.length === 0 ? 2 : 0 }),
  ],
  [
    'tooMany@trainingDay',
    (p) => ({
      ...p,
      trainingDay: Array.from({ length: 4 }, () => ({
        kind: 'run' as const,
        minutes: 10,
        intensity: 'moderate' as const,
      })),
      trainingDaysPerWeek: 3,
    }),
  ],
  [
    'outOfBounds@trainingDay.0.minutes',
    (p) => ({
      ...p,
      trainingDay: [{ kind: 'run', minutes: 241, intensity: 'moderate' }],
      trainingDaysPerWeek: 3,
    }),
  ],
  [
    'outOfBounds@trainingDay.0.kind',
    (p) => ({
      ...p,
      trainingDay: [{ kind: '§x' as never, minutes: 30, intensity: 'moderate' }],
      trainingDaysPerWeek: 3,
    }),
  ],
];
const measurementFaults: readonly Fault<Measurement>[] = [
  ['badDate@date', (m) => ({ ...m, date: '§2026-01-01' })],
  ['futureDate@date', (m) => ({ ...m, date: '2026-06-02' })],
  ['notFinite@weightKg', (m) => ({ ...m, weightKg: Number.NaN })],
  ['outOfBounds@weightKg', (m) => ({ ...m, weightKg: 251 })],
  ['badStep@weightKg', (m) => ({ ...m, weightKg: 70.05 })],
  ['outOfBounds@bodyFatPct', (m) => ({ ...m, bodyFatPct: 2.9 })],
  ['badStep@waistCm', (m) => ({ ...m, waistCm: 80.1 })],
  ['emptyMeasurement@', (m) => ({ date: m.date })],
];

const codes = (issues: readonly { code: string; path: string }[] | undefined) =>
  (issues ?? []).map((i) => `${i.code}@${i.path}`);

describe('E8 single-fault injection', () => {
  it('a profile fault yields exactly that code at that path', () => {
    fc.assert(
      fc.property(profileArb, fc.constantFrom(...profileFaults), (p, [expected, inject]) => {
        expect(validateEstimateProfile(p, TODAY).ok).toBe(true);
        const r = validateEstimateProfile(inject(p), TODAY);
        expect(r.ok ? [] : codes(r.issues)).toEqual([expected]);
      }),
      { numRuns: RUNS, seed: 25_081 },
    );
  });
  it('a measurement fault yields exactly that code at that path', () => {
    fc.assert(
      fc.property(
        entriesArb,
        fc.constantFrom(...measurementFaults),
        (entries, [expected, inject]) => {
          const m = entries[0];
          if (!m) return;
          expect(validateMeasurement(m, TODAY).ok).toBe(true);
          const r = validateMeasurement(inject(m), TODAY);
          expect(r.ok ? [] : codes(r.issues)).toEqual([expected]);
        },
      ),
      OPTS,
    );
  });
});

describe('E8b malformed shapes never throw', () => {
  const shapes: readonly unknown[] = [null, undefined, 0, 'x', [], [null], true];
  it('a malformed root or session yields badShape, not a throw', () => {
    fc.assert(
      fc.property(profileArb, fc.constantFrom(...shapes), fc.boolean(), (p, bad, root) => {
        const input = root ? bad : { ...p, trainingDay: [bad], trainingDaysPerWeek: 3 };
        const r = validateEstimateProfile(input, TODAY);
        expect(r.ok ? [] : codes(r.issues)).toContain(
          root ? 'badShape@' : 'badShape@trainingDay.0',
        );
      }),
      OPTS,
    );
  });
  it('a malformed entry yields badShape, not a throw', () => {
    fc.assert(
      fc.property(profileArb, entriesArb, fc.constantFrom(...shapes), (p, entries, bad) => {
        const es = [bad, ...entries] as unknown as Measurement[];
        const r = estimateTargets({ profile: p, entries: es, review: null, today: TODAY });
        expect(r.ok ? [] : codes(r.issues)).toContain('badShape@entries.0');
      }),
      OPTS,
    );
  });
  it('validated values never carry a key outside the spec', () => {
    fc.assert(
      fc.property(profileArb, entriesArb, (p, entries) => {
        const ident = { personId: '§p', notes: '§t' };
        const pr = validateEstimateProfile(
          { ...p, ...ident, trainingDay: p.trainingDay.map((s) => ({ ...s, ...ident })) },
          TODAY,
        );
        expect(JSON.stringify(pr)).not.toContain('§');
        for (const m of entries)
          expect(JSON.stringify(validateMeasurement({ ...m, ...ident }, TODAY))).not.toContain('§');
      }),
      OPTS,
    );
  });
});

describe('E9 privacy marker', () => {
  it('no input string (marked with §) and no extra identity field reaches the output', () => {
    fc.assert(
      fc.property(
        profileArb,
        entriesArb,
        fc.constantFrom(
          ...profileFaults,
          ...measurementFaults.map(([c]) => [c, (p: EstimateProfile) => p] as const),
        ),
        fc.constantFrom(...measurementFaults),
        fc.boolean(),
        (p, entries, [, pf], [, mf], faultyEntry) => {
          const ident = { personId: '§person-a', name: '§Nome', notes: '§texto' };
          const profile = { ...pf(p), ...ident };
          const es = entries.map((m, i) => ({ ...(faultyEntry && i === 0 ? mf(m) : m), ...ident }));
          const r = estimateTargets({ profile, entries: es, review: null, today: TODAY });
          const out = JSON.stringify(r);
          expect(out).not.toContain('§');
          expect(out).not.toContain('personId');
          if (!r.ok)
            for (const i of r.issues ?? [])
              for (const v of Object.values(i.params ?? {})) expect(typeof v).toBe('number');
        },
      ),
      OPTS,
    );
  });
});
