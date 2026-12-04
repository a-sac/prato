import { DEFAULT_SHARING, DIET_CATEGORIES, MEASUREMENT_LEVELS } from '@prato/domain';
import type { SharingPrefs } from '@prato/domain';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import { sharedCategoryKeys, sharedWithYou } from './sharing.ts';

const prefs = fc.record({
  personalMeals: fc.boolean(),
  portions: fc.boolean(),
  plan: fc.boolean(),
  goals: fc.boolean(),
  logs: fc.boolean(),
  supplements: fc.boolean(),
  training: fc.boolean(),
  measurements: fc.constantFrom(...MEASUREMENT_LEVELS),
}) satisfies fc.Arbitrary<SharingPrefs>;

describe('sharedWithYou (012f AC20)', () => {
  it('nothing shared (defaults: meal switches on, diet off) reads "Não partilha dados de dieta contigo."', () => {
    expect(sharedWithYou({ ...DEFAULT_SHARING })).toBe(
      t('screens.household.sharing.sharesNothing'),
    );
  });

  it('lists diet categories in DIET_CATEGORIES order with the measurement level', () => {
    const all: SharingPrefs = {
      ...DEFAULT_SHARING,
      plan: true,
      goals: true,
      logs: true,
      supplements: true,
      training: true,
      measurements: 'trend',
    };
    expect(sharedWithYou(all)).toBe(
      'Partilha contigo: Plano alimentar, Objetivos, Registos e cumprimento, Medidas (só a tendência), Suplementos e Treino',
    );
    expect(sharedWithYou({ ...DEFAULT_SHARING, training: true, measurements: 'full' })).toBe(
      'Partilha contigo: Medidas e Treino',
    );
    expect(sharedWithYou({ ...DEFAULT_SHARING, plan: true })).toBe(
      'Partilha contigo: Plano alimentar',
    );
  });

  it('property: exactly the categories turned on, in order; meal switches never listed', () => {
    fc.assert(
      fc.property(prefs, (s) => {
        const keys = sharedCategoryKeys(s);
        const expected = DIET_CATEGORIES.filter((c) =>
          c === 'measurements' ? s.measurements !== 'off' : s[c],
        );
        expect(keys).toHaveLength(expected.length);
        const text = sharedWithYou(s);
        if (expected.length === 0) {
          expect(text).toBe(t('screens.household.sharing.sharesNothing'));
        }
        expect(text).not.toContain(t('screens.household.sharing.personalMeals.label'));
        expect(text).not.toContain(t('screens.household.sharing.portions.label'));
      }),
      { numRuns: 200, seed: 12_006 },
    );
  });
});
