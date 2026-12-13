/**
 * `derivedComplete` (spec 025d builder, ADR-099): built from 025a's `partial` flags, fail closed.
 * Synthetic plans and foods only; PGlite for the caller-scoped reads.
 */
import {
  deriveTargets,
  type Food,
  type IsoDate,
  observe,
  type PlanRulesContent,
  type Target,
  toDerivedTarget,
} from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DERIVED_PLAN,
  SYNTHETIC_FOODS,
} from '../../../../packages/domain/test/fixtures/synthetic-plan-foods.ts';
import { type ScopedDb, scopedDb } from '../db/scoped.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { putMeasurement, putProfile } from '../measurements/store.ts';
import { derivedCompleteFor, planFitInputs } from './inputs.ts';

const DAY0: IsoDate = '2026-12-02';
const placeholder: Target = { min: 2000, max: 2200, source: 'derived', reviewStatus: 'pending' };
const placeholderP: Target = { min: 100, max: 120, source: 'derived', reviewStatus: 'pending' };

/** Every equivalent resolves by `foodId` and every slot has exchanges, on both day types. */
const BASE: PlanRulesContent = {
  groups: [
    {
      id: 'cereals',
      name: 'Cereais',
      equivalents: [{ food: 'Arroz', grams: 100, foodId: 'f-rice' }],
    },
    {
      id: 'protein',
      name: 'Proteína',
      equivalents: [{ food: 'Frango', grams: 100, foodId: 'f-chicken' }],
    },
  ],
  slots: [
    {
      kind: 'breakfast',
      dayTypes: ['rest', 'training'],
      exchanges: [{ groupId: 'cereals', portions: 6 }],
    },
    {
      kind: 'lunch',
      dayTypes: ['rest', 'training'],
      exchanges: [{ groupId: 'protein', portions: 4 }],
    },
    {
      kind: 'dinner',
      dayTypes: ['rest', 'training'],
      exchanges: [
        { groupId: 'protein', portions: 3 },
        { groupId: 'cereals', portions: 4 },
      ],
    },
    {
      kind: 'afternoonSnack',
      dayTypes: ['training'],
      exchanges: [{ groupId: 'cereals', portions: 2 }],
    },
  ],
  daily: { rest: { kcal: placeholder, proteinG: placeholderP } },
  rules: [],
};

/** `BASE` with its daily targets stored as today's derivation (rest and training blocks). */
function storedDerived(content: PlanRulesContent, foods: readonly Food[]): PlanRulesContent {
  const d = deriveTargets(content, foods);
  if (!d.ok) throw new Error('derive failed');
  const block = (dt: 'rest' | 'training') => {
    const v = d.value.days[dt].daily;
    if (!v.kcal || !v.proteinG) throw new Error('no derived value');
    return {
      kcal: toDerivedTarget(v.kcal, 'kcal'),
      proteinG: toDerivedTarget(v.proteinG, 'proteinG'),
    };
  };
  return { ...content, daily: { rest: block('rest'), training: block('training') } };
}

const COMPLETE = storedDerived(BASE, SYNTHETIC_FOODS);
/** The same plan with one equivalent that matches no food: its derivation is `partial`. */
const PARTIAL: PlanRulesContent = {
  ...COMPLETE,
  groups: COMPLETE.groups.map((g) =>
    g.id === 'protein'
      ? { ...g, equivalents: [...g.equivalents, { food: 'Alimento inventado', grams: 100 }] }
      : g,
  ),
};

describe('derivedCompleteFor', () => {
  it('is true for each stored block whose derivation is complete and matches', () => {
    expect(derivedCompleteFor(COMPLETE, SYNTHETIC_FOODS)).toEqual({
      rest: { kcal: true, proteinG: true },
      training: { kcal: true, proteinG: true },
    });
  });

  it('is false for a partial derivation', () => {
    expect(derivedCompleteFor(PARTIAL, SYNTHETIC_FOODS)).toEqual({
      rest: { kcal: false, proteinG: false },
      training: { kcal: false, proteinG: false },
    });
  });

  it('is false when the stored range differs from the derivation', () => {
    const r = COMPLETE.daily.rest;
    const k = r.kcal ?? placeholder;
    const off = {
      ...COMPLETE,
      daily: { ...COMPLETE.daily, rest: { ...r, kcal: { ...k, min: k.min - 100 } } },
    };
    expect(derivedCompleteFor(off, SYNTHETIC_FOODS).rest).toEqual({ kcal: false, proteinG: true });
  });

  it('is false for a dietitian target, an invalid food, or a training block on the rest fallback', () => {
    const t = COMPLETE.daily.rest.kcal ?? placeholder;
    const dietitian = {
      ...COMPLETE,
      daily: {
        ...COMPLETE.daily,
        rest: { ...COMPLETE.daily.rest, kcal: { ...t, source: 'dietitian' as const } },
      },
    };
    expect(derivedCompleteFor(dietitian, SYNTHETIC_FOODS).rest?.kcal).toBe(false);
    const broken = SYNTHETIC_FOODS.map((f) => ({
      ...f,
      nutrients: { ...f.nutrients, energyKcal: -1 },
    }));
    expect(derivedCompleteFor(COMPLETE, broken).rest).toEqual({ kcal: false, proteinG: false });
    const restOnly = {
      ...COMPLETE,
      slots: COMPLETE.slots.filter((s) => s.dayTypes.includes('rest')),
    };
    expect(derivedCompleteFor(restOnly, SYNTHETIC_FOODS).training).toEqual({
      kcal: false,
      proteinG: false,
    });
  });

  it('omits the training block when the plan stores none; rest fails closed over training slots', () => {
    // BASE has a training-only slot, so its training derivation is higher than the stored rest.
    const daily = { rest: COMPLETE.daily.rest };
    expect(derivedCompleteFor({ ...COMPLETE, daily }, SYNTHETIC_FOODS)).toEqual({
      rest: { kcal: false, proteinG: false },
    });
  });

  it('rest-only storage vouches for training days only when they derive the same range', () => {
    const daily = { rest: COMPLETE.daily.rest };
    const restOnlySlots = {
      ...COMPLETE,
      daily,
      slots: COMPLETE.slots.filter((s) => s.dayTypes.includes('rest')),
    };
    expect(derivedCompleteFor(restOnlySlots, SYNTHETIC_FOODS)).toEqual({
      rest: { kcal: true, proteinG: true },
    });
    const noRestSlots = {
      ...restOnlySlots,
      slots: restOnlySlots.slots.map((s) => ({ ...s, dayTypes: ['rest' as const] })),
    };
    expect(derivedCompleteFor(noRestSlots, SYNTHETIC_FOODS)).toEqual({
      rest: { kcal: true, proteinG: true },
    });
  });

  it('a rest-only derived plan with higher training slots is never compared on training days', () => {
    const daily = { rest: COMPLETE.daily.rest };
    const content = { ...COMPLETE, daily };
    const d = deriveTargets(content, SYNTHETIC_FOODS);
    if (!d.ok) throw new Error('derive failed');
    const restK = d.value.days.rest.daily.kcal?.mid ?? 0;
    const trainK = d.value.days.training.daily.kcal?.mid ?? 0;
    expect(trainK).toBeGreaterThan(restK);
    const o = observe({
      at: DAY0,
      plan: {
        version: 1,
        effectiveFrom: '2026-11-01',
        content,
        derivedComplete: derivedCompleteFor(content, SYNTHETIC_FOODS),
      },
      estimate: null,
      training: { daysPerWeek: 4, minutesPerWeek: 240, source: 'routine' },
    });
    expect(o.plan.training).toEqual({ kcal: null, proteinG: null });
  });

  it('is false for the 025a synthetic plan with a partial derivation', () => {
    const d = derivedCompleteFor(DERIVED_PLAN, SYNTHETIC_FOODS);
    expect(d.rest?.kcal).toBe(false);
  });
});

describe('planFitInputs derivedComplete', () => {
  let t: TestDb;
  let ids: SeededHouseholds;
  let a: ScopedDb;
  let b: ScopedDb;
  const foods = () => SYNTHETIC_FOODS;

  const withEstimate = async (sdb: ScopedDb) => {
    const profile = {
      sex: 'male',
      birthYear: 1990,
      heightCm: 180,
      dailyActivity: 'seated',
      trainingDay: [{ kind: 'crossfit', minutes: 60, intensity: 'vigorous' }],
      trainingDaysPerWeek: 4,
    };
    expect((await putProfile(sdb, profile, DAY0)).ok).toBe(true);
    expect((await putMeasurement(sdb, DAY0, { weightKg: 80 }, DAY0, 'app')).ok).toBe(true);
  };

  beforeEach(async () => {
    t = await createTestDb();
    ids = await seedHouseholds(t.db);
    a = scopedDb(t.db, await scopeForPerson(t.db, ids.personA));
    b = scopedDb(t.db, await scopeForPerson(t.db, ids.personB));
  });
  afterEach(async () => {
    await t.close();
  });

  it('a complete derived plan is compared: derived sources and plan values', async () => {
    await seedActivePlan(a, COMPLETE, '2026-11-01');
    await withEstimate(a);
    const i = await planFitInputs(a, DAY0, undefined, foods);
    if (!i.observe) throw new Error('expected an observation');
    const o = observe(i.observe);
    expect(o.plan.sources).toEqual({ kcal: 'derived', proteinG: 'derived' });
    expect(o.plan.rest.kcal).not.toBeNull();
    expect(o.plan.training.proteinG).not.toBeNull();
    expect(o.estimate).not.toBeNull();
  });

  it('a partial derived plan is derivedPartial and never compared', async () => {
    await seedActivePlan(a, PARTIAL, '2026-11-01');
    await withEstimate(a);
    const i = await planFitInputs(a, DAY0, undefined, foods);
    if (!i.observe) throw new Error('expected an observation');
    const o = observe(i.observe);
    expect(o.plan.sources).toEqual({ kcal: 'derivedPartial', proteinG: 'derivedPartial' });
    expect(o.plan.rest).toEqual({ kcal: null, proteinG: null });
    expect(o.plan.training).toEqual({ kcal: null, proteinG: null });
  });

  it("B's derived plan never influences A's inputs, and B reads only B's plan", async () => {
    await seedActivePlan(a, PARTIAL, '2026-11-01');
    await withEstimate(a);
    const alone = await planFitInputs(a, DAY0, undefined, foods);
    await seedActivePlan(b, COMPLETE, '2026-11-01');
    await withEstimate(b);
    const withB = await planFitInputs(a, DAY0, undefined, foods);
    expect(withB).toEqual(alone);
    expect(alone.observe?.plan.derivedComplete?.rest).toEqual({ kcal: false, proteinG: false });
    const forB = await planFitInputs(b, DAY0, undefined, foods);
    expect(forB.observe?.plan.derivedComplete?.rest).toEqual({ kcal: true, proteinG: true });
    expect(forB.observe?.plan.content).toEqual(COMPLETE);
  });
});
