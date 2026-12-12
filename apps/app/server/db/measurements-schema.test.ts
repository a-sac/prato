/** Spec 025b1: `body_measurement` and `estimate_profile` constraints, by SQLSTATE (synthetic rows). */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyMeasurement, estimateProfile, person } from './schema.ts';
import { seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';

async function sqlstate(p: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    const err = (e as { cause?: unknown }).cause ?? e;
    return (err as { code?: string }).code;
  }
  throw new Error('expected the query to be rejected');
}

let t: TestDb;
let ids: SeededHouseholds;

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

type M = typeof bodyMeasurement.$inferInsert;
type P = typeof estimateProfile.$inferInsert;
const m = (over: Partial<M> = {}): M => ({
  personId: ids.personA,
  measuredOn: '2026-03-02',
  weightG: 80100,
  source: 'app',
  ...over,
});
const p = (over: Partial<P> = {}): P => ({
  personId: ids.personA,
  sex: 'male',
  birthYear: 1990,
  heightMm: 1800,
  dailyActivity: 'seated',
  trainingDaysPerWeek: 0,
  ...over,
});

describe('body_measurement (025b1)', () => {
  it('stores fixed-point values with nulls for absent ones', async () => {
    const [r] = await t.db
      .insert(bodyMeasurement)
      .values(m({ bodyFatPermille: 205, waistMm: 855 }))
      .returning();
    expect(r).toMatchObject({ weightG: 80100, bodyFatPermille: 205, waistMm: 855, source: 'app' });
    const [only] = await t.db
      .insert(bodyMeasurement)
      .values(m({ measuredOn: '2026-03-03', weightG: null, waistMm: 900 }))
      .returning();
    expect(only).toMatchObject({ weightG: null, bodyFatPermille: null, waistMm: 900 });
  });

  it('checks bounds, steps, source and that at least one value is present', async () => {
    const ins = (over: Partial<M>) => t.db.insert(bodyMeasurement).values(m(over));
    expect(await sqlstate(ins({ weightG: 29900 }))).toBe('23514');
    expect(await sqlstate(ins({ weightG: 250100 }))).toBe('23514');
    expect(await sqlstate(ins({ weightG: 80150 }))).toBe('23514');
    expect(await sqlstate(ins({ bodyFatPermille: 29 }))).toBe('23514');
    expect(await sqlstate(ins({ bodyFatPermille: 601 }))).toBe('23514');
    expect(await sqlstate(ins({ waistMm: 395 }))).toBe('23514');
    expect(await sqlstate(ins({ waistMm: 2005 }))).toBe('23514');
    expect(await sqlstate(ins({ waistMm: 853 }))).toBe('23514');
    expect(await sqlstate(ins({ source: 'dietitian' as 'app' }))).toBe('23514');
    expect(await sqlstate(ins({ weightG: null }))).toBe('23514');
    expect(await sqlstate(ins({ personId: ids.h1 }))).toBe('23503');
    await ins({ weightG: 30000, bodyFatPermille: 30, waistMm: 400 });
    await ins({ measuredOn: '2026-03-04', weightG: 250000, bodyFatPermille: 600, waistMm: 2000 });
  });

  it('allows one entry per person per day; another person or day is free', async () => {
    await t.db.insert(bodyMeasurement).values(m());
    expect(await sqlstate(t.db.insert(bodyMeasurement).values(m()))).toBe('23505');
    await t.db.insert(bodyMeasurement).values(m({ measuredOn: '2026-03-03' }));
    await t.db.insert(bodyMeasurement).values(m({ personId: ids.personB }));
  });
});

describe('estimate_profile (025b1)', () => {
  it('stores a profile with an empty training day, no review and no goal by default', async () => {
    const [r] = await t.db.insert(estimateProfile).values(p()).returning();
    expect(r).toMatchObject({ trainingDay: [], review: null, goal: null, sportContext: null });
  });

  it('checks enums, bounds, steps, json shapes and the training-day consistency', async () => {
    const ins = (over: Partial<P>) => t.db.insert(estimateProfile).values(p(over));
    const one = [{ kind: 'run', minutes: 30, intensity: 'moderate' }];
    expect(await sqlstate(ins({ sex: 'other' as 'male' }))).toBe('23514');
    expect(await sqlstate(ins({ dailyActivity: 'lazy' as 'seated' }))).toBe('23514');
    expect(await sqlstate(ins({ heightMm: 1195 }))).toBe('23514');
    expect(await sqlstate(ins({ heightMm: 2305 }))).toBe('23514');
    expect(await sqlstate(ins({ heightMm: 1803 }))).toBe('23514');
    expect(await sqlstate(ins({ birthYear: 1899 }))).toBe('23514');
    expect(await sqlstate(ins({ trainingDaysPerWeek: 8, trainingDay: one }))).toBe('23514');
    expect(await sqlstate(ins({ trainingDaysPerWeek: 3 }))).toBe('23514');
    expect(await sqlstate(ins({ trainingDay: one }))).toBe('23514');
    expect(await sqlstate(ins({ trainingDay: { kind: 'run' } }))).toBe('23514');
    expect(await sqlstate(ins({ trainingDay: [1, 2, 3, 4], trainingDaysPerWeek: 2 }))).toBe(
      '23514',
    );
    expect(await sqlstate(ins({ review: [] }))).toBe('23514');
    expect(await sqlstate(ins({ goal: 'loseWeight' as 'maintenance' }))).toBe('23514');
    expect(await sqlstate(ins({ sportContext: 'x'.repeat(61) }))).toBe('23514');
    expect(await sqlstate(ins({ sex: null as unknown as 'male' }))).toBe('23502');
    expect(await sqlstate(ins({ personId: ids.h1 }))).toBe('23503');
    await ins({
      trainingDay: one,
      trainingDaysPerWeek: 3,
      review: { key: 'k' },
      goal: 'performance',
    });
  });

  it('allows one profile per person', async () => {
    await t.db.insert(estimateProfile).values(p());
    expect(await sqlstate(t.db.insert(estimateProfile).values(p()))).toBe('23505');
    await t.db.insert(estimateProfile).values(p({ personId: ids.personB }));
  });

  it("deleting a person cascades only that person's rows", async () => {
    await t.db.insert(bodyMeasurement).values([m(), m({ personId: ids.personB })]);
    await t.db.insert(estimateProfile).values([p(), p({ personId: ids.personB })]);
    await t.db.delete(person).where(eq(person.id, ids.personA));
    const ms = await t.db.select().from(bodyMeasurement);
    const ps = await t.db.select().from(estimateProfile);
    expect(ms.map((r) => r.personId)).toEqual([ids.personB]);
    expect(ps.map((r) => r.personId)).toEqual([ids.personB]);
  });
});
