/**
 * Spec 025b1 store half: the estimate read window and the `source` 025b3's MCP capability will
 * write. Synthetic values only; H1 = A, B.
 */
import { addDays, estimateTargets, type Measurement } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scopedDb } from '../db/scoped.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { currentEstimate, ESTIMATE_WINDOW_DAYS, putMeasurement, putProfile } from './store.ts';

let t: TestDb;
let ids: SeededHouseholds;

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));
const TODAY = '2026-12-02';
const PROFILE = {
  sex: 'female',
  birthYear: 1985,
  heightCm: 165,
  dailyActivity: 'mixed',
  trainingDay: [{ kind: 'strength', minutes: 45, intensity: 'moderate' }],
  trainingDaysPerWeek: 3,
} as const;

describe('measurement store', () => {
  it("records the writer's source (claude for 025b3)", async () => {
    const a = await sdbOf(ids.personA);
    expect((await putMeasurement(a, TODAY, { weightKg: 60 }, TODAY, 'claude')).ok).toBe(true);
    expect(await t.query('select source from body_measurement')).toEqual([{ source: 'claude' }]);
  });

  // The store reads only a window before the latest weighing; it must equal the full history.
  it.each<[string, Measurement[]]>([
    [
      'body fat 90 days back, nearest weighing far before it',
      [
        { date: '2026-03-01', weightKg: 61 },
        { date: addDays(TODAY, -90), bodyFatPct: 25 },
        { date: TODAY, weightKg: 60 },
      ],
    ],
    [
      'body fat 60 days back with a tie of weighings around it',
      [
        { date: addDays(TODAY, -65), weightKg: 64 },
        { date: addDays(TODAY, -60), bodyFatPct: 24 },
        { date: addDays(TODAY, -55), weightKg: 62 },
        { date: TODAY, weightKg: 61 },
      ],
    ],
    [
      'latest body fat years old (ignored, still flagged)',
      [
        { date: '2023-05-01', weightKg: 70, bodyFatPct: 30 },
        { date: '2025-01-01', weightKg: 66 },
        { date: TODAY, weightKg: 60 },
      ],
    ],
    [
      'body fat after the latest weighing',
      [
        { date: addDays(TODAY, -20), weightKg: 60 },
        { date: addDays(TODAY, -2), bodyFatPct: 22, waistCm: 70 },
      ],
    ],
  ])('the windowed read equals the full history: %s', async (_n, entries) => {
    const a = await sdbOf(ids.personA);
    expect((await putProfile(a, PROFILE, TODAY)).ok).toBe(true);
    for (const e of entries) {
      expect((await putMeasurement(a, e.date, e, TODAY, 'app')).ok).toBe(true);
    }
    const full = estimateTargets({ profile: PROFILE, entries, review: null, today: TODAY });
    if (!full.ok) throw new Error('fixture must estimate');
    expect(await currentEstimate(a, TODAY)).toEqual({ status: 'ok', estimate: full.value });
    expect(ESTIMATE_WINDOW_DAYS).toBe(180);
  });
});
