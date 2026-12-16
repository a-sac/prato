/**
 * Plan-fit store (spec 025d): the CAS loop under lost races, the read-only (MCP) path and the
 * mapping of 025b's estimate and routine. PGlite with synthetic rows only.
 */
import { addDays, estimateTargets, type IsoDate, type PlanRulesContent } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SYNTHETIC_PLAN } from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { type ScopedDb, scopedDb } from '../db/scoped.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { putMeasurement, putProfile } from '../measurements/store.ts';
import { loadCurrent } from '../plan-rules/store.ts';
import { routineTraining, toPlanFitEstimate } from './inputs.ts';
import {
  PLAN_FIT_WRITE_RETRIES,
  planFitActionFor,
  readPlanFit,
  StoredPlanFitInvalid,
} from './store.ts';

const DAY0: IsoDate = '2026-12-02';

const target = (min: number, max: number) =>
  ({ min, max, source: 'dietitian', reviewStatus: 'pending' }) as const;
const LOW_PLAN: PlanRulesContent = {
  ...SYNTHETIC_PLAN,
  daily: {
    rest: { kcal: target(1400, 1600), proteinG: target(80, 100) },
    training: { kcal: target(1500, 1700), proteinG: target(80, 100) },
  },
};
const G1 = {
  sex: 'male',
  birthYear: 1990,
  heightCm: 180,
  dailyActivity: 'seated',
  trainingDay: [{ kind: 'crossfit', minutes: 60, intensity: 'vigorous' }],
  trainingDaysPerWeek: 4,
};

let t: TestDb;
let ids: SeededHouseholds;
let a: ScopedDb;

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
  a = scopedDb(t.db, await scopeForPerson(t.db, ids.personA));
  await seedActivePlan(a, LOW_PLAN, '2026-11-01');
  expect((await putProfile(a, G1, DAY0)).ok).toBe(true);
  expect((await putMeasurement(a, DAY0, { weightKg: 80 }, DAY0, 'app')).ok).toBe(true);
});
afterEach(async () => {
  await t.close();
});

const rows = () => t.query<{ rev: number; doc: unknown }>('select rev, doc from plan_fit');

/** `a` whose every write loses the race: updates match no row, inserts hit the unique key. */
function losing(counter: { writes: number }): ScopedDb {
  const unique = Object.assign(new Error('duplicate key'), { code: '23505' });
  const own = {
    ...a.own,
    update: async () => {
      counter.writes++;
      return Promise.resolve([]);
    },
    insert: async () => {
      counter.writes++;
      return Promise.reject(unique);
    },
  } as unknown as ScopedDb['own'];
  return { ...a, own };
}

describe('readPlanFit', () => {
  it('after the retries serves the in-memory result without writing', async () => {
    const counter = { writes: 0 };
    const r = await readPlanFit(losing(counter), DAY0);
    expect(counter.writes).toBe(PLAN_FIT_WRITE_RETRIES + 1);
    expect(r.summary?.asOf).toBe(DAY0);
    expect(await rows()).toEqual([]);
  });

  it('readOnly records the observation in memory and never writes', async () => {
    const r = await readPlanFit(a, addDays(DAY0, 20), { readOnly: true });
    expect(r.summary).not.toBeNull();
    expect(await rows()).toEqual([]);
    await readPlanFit(a, DAY0);
    const before = JSON.stringify(await rows());
    const later = await readPlanFit(a, addDays(DAY0, 20), { readOnly: true });
    expect(later.view.kinds).toEqual(['energyBelowEstimate', 'proteinBelowEstimate']);
    expect(JSON.stringify(await rows())).toBe(before);
  });

  it('reuses already-loaded plan versions instead of reading them again', async () => {
    const current = await loadCurrent(a);
    const tables: string[] = [];
    const own = {
      ...a.own,
      select: ((name: string, opts?: unknown) => {
        tables.push(name);
        return (a.own.select as (n: string, o?: unknown) => unknown)(name, opts);
      }) as ScopedDb['own']['select'],
    } as ScopedDb['own'];
    const r = await readPlanFit({ ...a, own }, DAY0, { readOnly: true, current });
    expect(r.summary?.asOf).toBe(DAY0);
    expect(tables).not.toContain('plan_rules_version');
    tables.length = 0;
    await readPlanFit({ ...a, own }, DAY0, { readOnly: true });
    expect(tables).toContain('plan_rules_version');
  });

  it('a second change on the same day replaces that day’s entry', async () => {
    await readPlanFit(a, DAY0);
    await seedActivePlan(a, { ...LOW_PLAN, notes: 'Outra nota' }, '2026-11-02');
    await readPlanFit(a, DAY0);
    const [row] = await rows();
    const timeline = (row?.doc as { timeline: { plan: { version: number } }[] }).timeline;
    expect(timeline.map((o) => o.plan.version)).toEqual([2]);
    expect(row?.rev).toBe(2);
  });

  it('a stored entry dated after today is kept and never overwritten', async () => {
    await readPlanFit(a, addDays(DAY0, 3));
    await seedActivePlan(a, { ...LOW_PLAN, notes: 'Outra nota' }, '2026-11-02');
    const before = JSON.stringify(await rows());
    const r = await readPlanFit(a, DAY0);
    expect(r.view.visible).toBe(false);
    expect(JSON.stringify(await rows())).toBe(before);
  });

  it('a stored document that fails validation throws with codes only', async () => {
    await t.query(`insert into plan_fit (person_id, doc) values ('${ids.personA}', '{"v":1}')`);
    const e = await readPlanFit(a, DAY0).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(StoredPlanFitInvalid);
    expect((e as StoredPlanFitInvalid).message).toBe('plan_fit_doc_invalid');
  });
});

describe('planFitActionFor', () => {
  it('is a conflict after the retries and writes nothing', async () => {
    const counter = { writes: 0 };
    expect(await planFitActionFor(losing(counter), 'snooze', DAY0)).toEqual({
      ok: false,
      error: 'conflict',
    });
    expect(counter.writes).toBe(PLAN_FIT_WRITE_RETRIES + 1);
    expect(await rows()).toEqual([]);
  });
});

describe('inputs', () => {
  it('maps 025b’s estimate: rest and training ranges, method, PAL and g/kg', () => {
    const r = estimateTargets({
      profile: {
        sex: 'male',
        birthYear: 1990,
        heightCm: 180,
        dailyActivity: 'seated',
        trainingDay: [{ kind: 'crossfit', minutes: 60, intensity: 'vigorous' }],
        trainingDaysPerWeek: 4,
      },
      entries: [{ date: DAY0, weightKg: 80 }],
      review: null,
      today: DAY0,
    });
    if (!r.ok) throw new Error('estimate');
    const e = r.value;
    const m = toPlanFitEstimate(e);
    expect(m.rest.kcal).toEqual([e.daily.rest.kcal.min, e.daily.rest.kcal.max]);
    expect(m.training.proteinG).toEqual([
      e.daily.training?.proteinG.min,
      e.daily.training?.proteinG.max,
    ]);
    expect(m.method).toEqual({
      energy: 'mifflinStJeor',
      activityFactor: [...e.basis.pal],
      proteinGPerKg: [...e.basis.proteinGPerKg],
    });
    // Without training days the training day reads the rest day.
    const rest = toPlanFitEstimate({
      ...e,
      daily: { rest: e.daily.rest },
      bmr: { ...e.bmr, methods: ['cunningham'] },
    });
    expect(rest.training).toEqual(rest.rest);
    expect(rest.method.energy).toBe('cunningham');
    expect(toPlanFitEstimate({ ...e, bmr: { ...e.bmr, methods: [] } }).method.energy).toBe(
      'mifflinStJeor',
    );
  });

  it('the routine load is days × the typical day’s minutes; none without a profile', () => {
    expect(
      routineTraining({
        trainingDaysPerWeek: 4,
        trainingDay: [{ minutes: 60 }, { minutes: 30 }],
      }),
    ).toEqual({ daysPerWeek: 4, minutesPerWeek: 360, source: 'routine' });
    expect(routineTraining(null)).toEqual({ daysPerWeek: 0, minutesPerWeek: 0, source: 'routine' });
  });
});
