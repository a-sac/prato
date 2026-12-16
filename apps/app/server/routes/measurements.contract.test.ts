/**
 * Contract tests for `/api/me/measurements*`, `/api/me/estimate-profile` and `/api/me/estimates*`
 * (spec 025b1). PGlite through `app.request()`; synthetic values only. H1 = A (owner) + B
 * (partner), H2 = C (owner). Fixed clock: 2026-12-02 in Lisbon, so a 1990 birth year is age 35.5
 * (025b's golden G1: male, 180 cm, 80 kg, seated, one 60-min vigorous crossfit session).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestAuthApp, sessionCookie } from '../auth/test/harness.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { SYNTHETIC_PLAN } from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { scopedDb } from '../db/scoped.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { MEASUREMENTS_BODY_LIMIT } from './measurements.ts';

const NOW = new Date('2026-12-02T10:00:00Z');
const TODAY = '2026-12-02';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => NOW } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b' | 'c';
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
interface Reply {
  status: number;
  text: string;
  headers: Headers;
  json: Record<string, unknown>;
}

async function call(
  who: Who,
  method: Method,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<Reply> {
  const res = await api(who === 'c' ? hh.hc.app : hh.h.app, method, path, {
    cookie: hh.cookies[who],
    ...(body === undefined ? {} : { body }),
    ...(headers ? { headers } : {}),
  });
  const text = await res.text();
  return {
    status: res.status,
    text,
    headers: res.headers,
    json: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
  };
}

const G1 = {
  sex: 'male',
  birthYear: 1990,
  heightCm: 180,
  dailyActivity: 'seated',
  trainingDay: [{ kind: 'crossfit', minutes: 60, intensity: 'vigorous' }],
  trainingDaysPerWeek: 4,
};

async function putProfile(who: Who, over: Record<string, unknown> = {}): Promise<Reply> {
  const r = await call(who, 'PUT', '/api/me/estimate-profile', { ...G1, ...over });
  expect(r.status).toBe(200);
  return r;
}
async function weigh(who: Who, date: string, body: Record<string, unknown>): Promise<Reply> {
  const r = await call(who, 'PUT', `/api/me/measurements/${date}`, body);
  expect(r.status).toBe(200);
  return r;
}

/** Every measurement and profile row, as JSON, for "wrote nothing" checks. */
async function allRows(): Promise<string> {
  return JSON.stringify(
    await t.query(
      `select 'm' as k, to_jsonb(m) - 'created_at' - 'updated_at' as r from body_measurement m
       union all select 'p', to_jsonb(p) - 'created_at' - 'updated_at' from estimate_profile p
       order by 1, 2`,
    ),
  );
}

interface Range {
  min: number;
  max: number;
  source: string;
  reviewStatus: string;
  method: string;
}
interface EstimateBody {
  status: string;
  estimate: {
    daily: { rest: { kcal: Range; proteinG: Range }; training?: { kcal: Range; proteinG: Range } };
    bmr: { methods: string[] };
    basis: { weightKg: number; weightDate: string };
  };
}
const estimate = async (who: Who = 'a') =>
  (await call(who, 'GET', '/api/me/estimates')).json as unknown as EstimateBody;

describe('measurements', () => {
  it('starts empty, no-store', async () => {
    const r = await call('a', 'GET', '/api/me/measurements');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({ entries: [] });
  });

  it('PUT stores an entry in fixed point and returns it with nulls for absent values', async () => {
    const r = await call('a', 'PUT', '/api/me/measurements/2026-12-01', {
      weightKg: 80.1,
      bodyFatPct: 20.5,
      waistCm: 85.5,
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({
      entry: { date: '2026-12-01', weightKg: 80.1, bodyFatPct: 20.5, waistCm: 85.5 },
    });
    const rows = await t.query(
      'select weight_g, body_fat_permille, waist_mm, source from body_measurement',
    );
    expect(rows).toEqual([
      { weight_g: 80100, body_fat_permille: 205, waist_mm: 855, source: 'app' },
    ]);
    const only = await weigh('a', '2026-11-30', { waistCm: 86 });
    expect(only.json.entry).toEqual({
      date: '2026-11-30',
      weightKg: null,
      bodyFatPct: null,
      waistCm: 86,
    });
  });

  it('lists newest first and honours limit up to 400', async () => {
    await weigh('a', '2026-11-28', { weightKg: 80 });
    await weigh('a', TODAY, { weightKg: 79.5 });
    await weigh('a', '2026-11-30', { weightKg: 79.8 });
    const all = (await call('a', 'GET', '/api/me/measurements')).json.entries as {
      date: string;
    }[];
    expect(all.map((e) => e.date)).toEqual([TODAY, '2026-11-30', '2026-11-28']);
    const two = (await call('a', 'GET', '/api/me/measurements?limit=2')).json.entries as unknown[];
    expect(two).toHaveLength(2);
    expect((await call('a', 'GET', '/api/me/measurements?limit=400')).status).toBe(200);
    for (const bad of ['0', '401', 'abc', '2.5']) {
      const r = await call('a', 'GET', `/api/me/measurements?limit=${bad}`);
      expect(r.status).toBe(400);
      expect(r.json).toEqual({
        code: 'MEASUREMENT_INVALID',
        issues: [{ code: 'outOfBounds', path: 'limit', params: { min: 1, max: 400 } }],
      });
    }
  });

  it('PUT on the same day replaces the entry (one per day)', async () => {
    await weigh('a', TODAY, { weightKg: 80, bodyFatPct: 20 });
    const r = await weigh('a', TODAY, { weightKg: 81 });
    expect(r.json.entry).toEqual({ date: TODAY, weightKg: 81, bodyFatPct: null, waistCm: null });
    expect(await t.query('select count(*)::int as n from body_measurement')).toEqual([{ n: 1 }]);
  });

  it('parallel first writes for one day leave one row', async () => {
    const rs = await Promise.all([
      call('a', 'PUT', `/api/me/measurements/${TODAY}`, { weightKg: 80 }),
      call('a', 'PUT', `/api/me/measurements/${TODAY}`, { weightKg: 81 }),
    ]);
    expect(rs.map((r) => r.status)).toEqual([200, 200]);
    expect(await t.query('select count(*)::int as n from body_measurement')).toEqual([{ n: 1 }]);
  });

  it('DELETE removes the entry and is 204 when there is none', async () => {
    await weigh('a', TODAY, { weightKg: 80 });
    const d = await call('a', 'DELETE', `/api/me/measurements/${TODAY}`);
    expect(d.status).toBe(204);
    expect(d.text).toBe('');
    expect(await allRows()).toBe('[]');
    expect((await call('a', 'DELETE', `/api/me/measurements/${TODAY}`)).status).toBe(204);
    const bad = await call('a', 'DELETE', '/api/me/measurements/not-a-date');
    expect(bad.status).toBe(400);
    expect(bad.json).toEqual({
      code: 'MEASUREMENT_INVALID',
      issues: [{ code: 'badDate', path: 'date' }],
    });
  });

  it.each<[string, string, unknown, { code: string; path: string }]>([
    ['empty', TODAY, {}, { code: 'emptyMeasurement', path: '' }],
    ['all null', TODAY, { weightKg: null }, { code: 'emptyMeasurement', path: '' }],
    ['light', TODAY, { weightKg: 29.9 }, { code: 'outOfBounds', path: 'weightKg' }],
    ['heavy', TODAY, { weightKg: 250.1 }, { code: 'outOfBounds', path: 'weightKg' }],
    ['weight step', TODAY, { weightKg: 80.05 }, { code: 'badStep', path: 'weightKg' }],
    ['body fat', TODAY, { bodyFatPct: 61 }, { code: 'outOfBounds', path: 'bodyFatPct' }],
    ['waist step', TODAY, { waistCm: 85.3 }, { code: 'badStep', path: 'waistCm' }],
    ['string', TODAY, { weightKg: '80' }, { code: 'notFinite', path: 'weightKg' }],
    ['future', '2026-12-03', { weightKg: 80 }, { code: 'futureDate', path: 'date' }],
    ['too old', '1999-12-31', { weightKg: 80 }, { code: 'badDate', path: 'date' }],
    ['not a date', '2026-02-30', { weightKg: 80 }, { code: 'badDate', path: 'date' }],
    ['array body', TODAY, [], { code: 'badShape', path: '' }],
  ])(
    'PUT rejects %s with MEASUREMENT_INVALID and writes nothing',
    async (_n, date, body, issue) => {
      const r = await call('a', 'PUT', `/api/me/measurements/${date}`, body);
      expect(r.status).toBe(400);
      expect(r.json.code).toBe('MEASUREMENT_INVALID');
      expect(r.json.issues).toContainEqual(expect.objectContaining(issue));
      expect(await allRows()).toBe('[]');
    },
  );

  it('rejects malformed JSON and bodies over the limit', async () => {
    const res = await hh.h.app.request(`https://prato.example/api/me/measurements/${TODAY}`, {
      method: 'PUT',
      headers: {
        origin: 'https://prato.example',
        cookie: hh.cookies.a,
        'content-type': 'application/json',
      },
      body: '{"weightKg":',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: 'MEASUREMENT_INVALID',
      issues: [{ code: 'badShape', path: '' }],
    });
    const big = await call('a', 'PUT', `/api/me/measurements/${TODAY}`, {
      weightKg: 80,
      pad: 'x'.repeat(MEASUREMENTS_BODY_LIMIT),
    });
    expect(big.status).toBe(413);
    expect(await allRows()).toBe('[]');
  });
});

describe('estimate profile', () => {
  it('starts as null, no-store', async () => {
    const r = await call('a', 'GET', '/api/me/estimate-profile');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({ profile: null });
  });

  it('PUT creates and then replaces the profile with its stated goal', async () => {
    const r = await putProfile('a', { goal: 'muscleGain', sportContext: '  CrossFit ' });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({ profile: { ...G1, goal: 'muscleGain', sportContext: 'CrossFit' } });
    const again = await putProfile('a', {
      heightCm: 180.5,
      dailyActivity: 'mixed',
      trainingDay: [],
      trainingDaysPerWeek: 0,
    });
    const want = {
      ...G1,
      heightCm: 180.5,
      dailyActivity: 'mixed',
      trainingDay: [],
      trainingDaysPerWeek: 0,
      goal: null,
      sportContext: null,
    };
    expect(again.json).toEqual({ profile: want });
    expect((await call('a', 'GET', '/api/me/estimate-profile')).json).toEqual({ profile: want });
    expect(await t.query('select height_mm from estimate_profile')).toEqual([{ height_mm: 1805 }]);
  });

  it.each<[string, Record<string, unknown>, { code: string; path: string }]>([
    ['a minor', { birthYear: 2010 }, { code: 'outOfBounds', path: 'birthYear' }],
    ['an unknown sex', { sex: 'x' }, { code: 'outOfBounds', path: 'sex' }],
    ['a height off step', { heightCm: 180.2 }, { code: 'badStep', path: 'heightCm' }],
    [
      'near-integer training days',
      { trainingDaysPerWeek: 4.0000001 },
      { code: 'badStep', path: 'trainingDaysPerWeek' },
    ],
    [
      'near-integer minutes',
      { trainingDay: [{ ...G1.trainingDay[0], minutes: 60.0000001 }] },
      { code: 'badStep', path: 'trainingDay.0.minutes' },
    ],
    [
      'days without sessions',
      { trainingDay: [], trainingDaysPerWeek: 3 },
      { code: 'inconsistent', path: 'trainingDaysPerWeek' },
    ],
    [
      'four sessions',
      { trainingDay: Array.from({ length: 4 }, () => G1.trainingDay[0]) },
      { code: 'tooMany', path: 'trainingDay' },
    ],
    ['an unknown goal', { goal: 'loseWeight' }, { code: 'unknownValue', path: 'goal' }],
    [
      'a multi-line sport context',
      { sportContext: 'a\nb' },
      { code: 'badText', path: 'sportContext' },
    ],
  ])('PUT rejects %s with PROFILE_INVALID and writes nothing', async (_n, over, issue) => {
    const r = await call('a', 'PUT', '/api/me/estimate-profile', { ...G1, ...over });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('PROFILE_INVALID');
    expect(r.json.issues).toContainEqual(expect.objectContaining(issue));
    expect(await allRows()).toBe('[]');
  });

  it('rejects a non-object body', async () => {
    const r = await call('a', 'PUT', '/api/me/estimate-profile', [G1]);
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ code: 'PROFILE_INVALID', issues: [{ code: 'badShape', path: '' }] });
  });
});

describe('estimates', () => {
  it('needs a profile and a weight first', async () => {
    const none = await call('a', 'GET', '/api/me/estimates');
    expect(none.status).toBe(200);
    expect(none.headers.get('cache-control')).toBe('no-store');
    expect(none.json).toEqual({ status: 'needsInput', missing: ['profile', 'weight'] });
    await putProfile('a');
    await weigh('a', TODAY, { waistCm: 85 });
    expect((await call('a', 'GET', '/api/me/estimates')).json).toEqual({
      status: 'needsInput',
      missing: ['weight'],
    });
  });

  it('gives the golden G1 ranges, estimated and pending review', async () => {
    await putProfile('a');
    await weigh('a', '2026-11-30', { weightKg: 80 });
    const e = await estimate();
    expect(e.status).toBe('ok');
    const { rest, training } = e.estimate.daily;
    const meta = { source: 'estimated', reviewStatus: 'pending', method: 'estimate-v1' };
    expect(rest.kcal).toEqual({ min: 2450, max: 3020, ...meta });
    expect(training?.kcal).toEqual({ min: 2850, max: 3540, ...meta });
    expect(rest.proteinG).toEqual({ min: 125, max: 180, ...meta });
    expect(e.estimate.bmr.methods).toEqual(['msj', 'tenHaaf']);
    expect(e.estimate.basis).toMatchObject({ weightKg: 80, weightDate: '2026-11-30' });
  });

  it('uses a recent body-fat reading and ignores readings older than the window', async () => {
    await putProfile('a');
    await weigh('a', '2026-03-01', { bodyFatPct: 18 });
    await weigh('a', TODAY, { weightKg: 80 });
    const old = (await call('a', 'GET', '/api/me/estimates')).json as {
      estimate: { flags: string[]; bmr: { methods: string[] } };
    };
    expect(old.estimate.flags).toContain('bodyFatIgnored');
    expect(old.estimate.bmr.methods).not.toContain('cunningham');
    await weigh('a', '2026-11-20', { weightKg: 80, bodyFatPct: 20 });
    expect((await estimate()).estimate.bmr.methods).toContain('cunningham');
  });

  it('is unavailable when a target leaves the plan bounds (never clamped)', async () => {
    await putProfile('a');
    await weigh('a', TODAY, { weightKg: 250 });
    expect((await call('a', 'GET', '/api/me/estimates')).json).toEqual({ status: 'unavailable' });
  });

  it('is unavailable when the stored age left 18–100, and the profile still reads', async () => {
    await putProfile('a');
    await weigh('a', TODAY, { weightKg: 80 });
    await t.query('update estimate_profile set birth_year = 1920');
    expect((await call('a', 'GET', '/api/me/estimates')).json).toEqual({ status: 'unavailable' });
    const p = await call('a', 'GET', '/api/me/estimate-profile');
    expect(p.status).toBe(200);
    expect(p.json.profile).toMatchObject({ birthYear: 1920 });
  });

  it('review: confirm, keep within 2 kg, reset on a profile change, clear', async () => {
    await putProfile('a');
    await weigh('a', TODAY, { weightKg: 80 });
    const c = await call('a', 'POST', '/api/me/estimates/review', { confirmed: true });
    expect(c.status).toBe(200);
    expect(c.headers.get('cache-control')).toBe('no-store');
    const confirmed = c.json as unknown as EstimateBody;
    expect(confirmed.estimate.daily.rest.kcal.reviewStatus).toBe('confirmedByDietitian');
    expect(confirmed.estimate.daily.training?.proteinG.reviewStatus).toBe('confirmedByDietitian');
    // A new weighing within 2 kg keeps the confirmation.
    await weigh('a', TODAY, { weightKg: 81.5 });
    expect((await estimate()).estimate.daily.rest.kcal.reviewStatus).toBe('confirmedByDietitian');
    await weigh('a', TODAY, { weightKg: 82.5 });
    expect((await estimate()).estimate.daily.rest.kcal.reviewStatus).toBe('pending');
    await weigh('a', TODAY, { weightKg: 80 });
    expect((await estimate()).estimate.daily.rest.kcal.reviewStatus).toBe('confirmedByDietitian');
    // A profile change resets it; the goal is not an equation input and does not.
    await putProfile('a', { goal: 'performance' });
    expect((await estimate()).estimate.daily.rest.kcal.reviewStatus).toBe('confirmedByDietitian');
    await putProfile('a', { heightCm: 181 });
    expect((await estimate()).estimate.daily.rest.kcal.reviewStatus).toBe('pending');
    // The reset is persisted: changing the profile back needs a new confirmation.
    expect(await t.query('select review from estimate_profile')).toEqual([{ review: null }]);
    await putProfile('a');
    expect((await estimate()).estimate.daily.rest.kcal.reviewStatus).toBe('pending');
    await call('a', 'POST', '/api/me/estimates/review', { confirmed: true });
    const off = await call('a', 'POST', '/api/me/estimates/review', { confirmed: false });
    expect(off.status).toBe(200);
    expect((off.json as unknown as EstimateBody).estimate.daily.rest.kcal.reviewStatus).toBe(
      'pending',
    );
    expect(await t.query('select review from estimate_profile')).toEqual([{ review: null }]);
  });

  it('review: stores only the snapshot (key, weight, body fat)', async () => {
    await putProfile('a');
    await weigh('a', TODAY, { weightKg: 80 });
    await call('a', 'POST', '/api/me/estimates/review', { confirmed: true });
    const [row] = await t.query<{ review: Record<string, unknown> }>(
      'select review from estimate_profile',
    );
    expect(Object.keys(row?.review ?? {}).sort()).toEqual(['bodyFatPct', 'key', 'weightKg']);
    expect(row?.review).toMatchObject({ weightKg: 80, bodyFatPct: null });
  });

  it('review: a malformed stored snapshot reads as pending', async () => {
    await putProfile('a');
    await weigh('a', TODAY, { weightKg: 80 });
    await call('a', 'POST', '/api/me/estimates/review', { confirmed: true });
    await t.query(`update estimate_profile set review = '{"key": 1}'`);
    expect((await estimate()).estimate.daily.rest.kcal.reviewStatus).toBe('pending');
  });

  it('review: nothing to confirm is 409; a bad body is 400', async () => {
    const none = await call('a', 'POST', '/api/me/estimates/review', { confirmed: true });
    expect(none.status).toBe(409);
    expect(none.json).toEqual({ code: 'NO_ESTIMATE' });
    const clear = await call('a', 'POST', '/api/me/estimates/review', { confirmed: false });
    expect(clear.status).toBe(200);
    expect(clear.json).toEqual({ status: 'needsInput', missing: ['profile', 'weight'] });
    for (const body of [{}, { confirmed: 'yes' }, [], { confirmed: true, extra: 1 }]) {
      const r = await call('a', 'POST', '/api/me/estimates/review', body);
      expect(r.status).toBe(400);
      expect(r.json).toEqual({ code: 'REVIEW_INVALID' });
    }
    expect(await allRows()).toBe('[]');
  });
});

describe('stored data is re-decoded on read', () => {
  it('a corrupt stored profile is a 500 that logs codes only', async () => {
    await putProfile('a');
    await t.query(
      `update estimate_profile set training_day = '[{"kind": "secretSport", "minutes": 61, "intensity": "moderate"}]'`,
    );
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await call('a', 'GET', '/api/me/estimate-profile');
    expect(r.status).toBe(500);
    expect(r.text).not.toContain('secretSport');
    const logged = errors.mock.calls.flat().map(String).join('\n');
    expect(logged).toMatch(/outOfBounds/);
    expect(logged).not.toMatch(/secretSport|61/);
  });
});

describe('privacy (H1 = A, B; H2 = C)', () => {
  /** A fills both tables, confirms a review and states a goal. */
  async function seedA(): Promise<void> {
    await putProfile('a', { goal: 'muscleGain', sportContext: 'Desporto de A' });
    await weigh('a', '2026-11-20', { weightKg: 83.7, bodyFatPct: 23.4, waistCm: 91.5 });
    await weigh('a', TODAY, { weightKg: 83.9 });
    await call('a', 'POST', '/api/me/estimates/review', { confirmed: true });
  }

  async function viewOf(who: Who): Promise<string[]> {
    const out: string[] = [];
    for (const path of [
      '/api/me/measurements',
      '/api/me/measurements?limit=400',
      '/api/me/estimate-profile',
      '/api/me/estimates',
      '/api/household',
      '/api/me',
    ]) {
      const r = await call(who, 'GET', path);
      out.push(`${String(r.status)} ${r.text}`);
    }
    return out;
  }

  it("twin run: B's and C's responses are byte-identical with and without A's data", async () => {
    const bBefore = await viewOf('b');
    const cBefore = await viewOf('c');
    await seedA();
    expect(await viewOf('b')).toEqual(bBefore);
    expect(await viewOf('c')).toEqual(cBefore);
  });

  it('every switch on still opens no route to B: there is no peer view yet (private)', async () => {
    await seedA();
    const on = await call('a', 'PATCH', '/api/me/sharing', {
      goals: true,
      training: true,
      measurements: 'full',
    });
    expect(on.status).toBe(200);
    const b = (await viewOf('b')).join('\n');
    expect(b).not.toMatch(/83\.7|83\.9|23\.4|91\.5|Desporto de A|muscleGain|1990/);
    expect(b).toContain('"status":"needsInput"');
  });

  it('a forged personId in body, query or header is ignored', async () => {
    await seedA();
    const before = await allRows();
    const forged = { 'x-person-id': hh.ids.personA, 'x-prato-person': hh.ids.personA };
    const q = `?personId=${hh.ids.personA}`;
    const list = await call('b', 'GET', `/api/me/measurements${q}`, undefined, forged);
    expect(list.json).toEqual({ entries: [] });
    const prof = await call('b', 'GET', `/api/me/estimate-profile${q}`, undefined, forged);
    expect(prof.json).toEqual({ profile: null });
    const est = await call('b', 'GET', `/api/me/estimates${q}`, undefined, forged);
    expect(est.json).toEqual({ status: 'needsInput', missing: ['profile', 'weight'] });
    // B's writes land on B's own rows; A's rows are untouched.
    const w = await call(
      'b',
      'PUT',
      `/api/me/measurements/${TODAY}${q}`,
      { weightKg: 60, personId: hh.ids.personA },
      forged,
    );
    expect(w.status).toBe(200);
    const p = await call(
      'b',
      'PUT',
      `/api/me/estimate-profile${q}`,
      { ...G1, sex: 'female', personId: hh.ids.personA },
      forged,
    );
    expect(p.status).toBe(200);
    expect(
      (await call('b', 'DELETE', `/api/me/measurements/${TODAY}${q}`, undefined, forged)).status,
    ).toBe(204);
    const r = await call('b', 'POST', `/api/me/estimates/review${q}`, { confirmed: false }, forged);
    expect(r.status).toBe(200);
    const owners = await t.query<{ person_id: string }>(
      `select person_id from estimate_profile where sex = 'female'`,
    );
    expect(owners).toEqual([{ person_id: hh.ids.personB }]);
    const aRows = JSON.parse(before) as { k: string; r: { person_id: string } }[];
    const now = JSON.parse(await allRows()) as { k: string; r: { person_id: string } }[];
    expect(now.filter((x) => x.r.person_id === hh.ids.personA)).toEqual(aRows);
  });

  it('no log line ever carries a measurement value', async () => {
    const spies = (['error', 'info', 'log', 'warn'] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation(() => undefined),
    );
    await seedA();
    await call('a', 'GET', '/api/me/measurements');
    await call('a', 'GET', '/api/me/estimates');
    await call('a', 'PUT', `/api/me/measurements/${TODAY}`, { weightKg: 300.7 });
    await call('a', 'PUT', '/api/me/estimate-profile', { ...G1, heightCm: 999.5 });
    await t.query(`update estimate_profile set training_day = '[{"kind": "run"}]'`);
    await call('a', 'GET', '/api/me/estimates');
    const lines = spies.flatMap((s) => s.mock.calls.flat().map(String)).join('\n');
    expect(lines).not.toMatch(/83\.7|83\.9|23\.4|91\.5|300\.7|999\.5|Desporto/);
  });

  it("deleting A's person cascades only A's rows", async () => {
    await seedA();
    await putProfile('b', { sex: 'female' });
    await weigh('b', TODAY, { weightKg: 60 });
    const bView = await viewOf('b');
    await t.query(`delete from person where id = '${hh.ids.personA}'`);
    const owners = await t.query<{ p: string }>(
      `select distinct person_id as p from body_measurement
       union select distinct person_id from estimate_profile`,
    );
    expect(owners).toEqual([{ p: hh.ids.personB }]);
    expect((await viewOf('b')).slice(0, 4)).toEqual(bView.slice(0, 4));
  });
});

describe('025b2 review: entries beyond the newest page', () => {
  /** 91 daily weighings ending on TODAY, so the oldest is not in the default page of 90. */
  async function seed91(): Promise<string> {
    const day = (i: number) =>
      new Date(Date.parse(`${TODAY}T00:00:00Z`) - i * 86_400_000).toISOString().slice(0, 10);
    for (let i = 0; i < 91; i++) await weigh('a', day(i), { weightKg: 80 });
    return day(90);
  }

  it('GET /:date reads an entry older than the newest 90, and pages with ?before=', async () => {
    const oldest = await seed91();
    await weigh('a', oldest, { weightKg: 81, waistCm: 90 });
    const page = await call('a', 'GET', '/api/me/measurements');
    expect((page.json.entries as unknown[]).length).toBe(90);
    expect(page.text).not.toContain(oldest);
    const one = await call('a', 'GET', `/api/me/measurements/${oldest}`);
    expect(one.status).toBe(200);
    expect(one.json).toEqual({
      entry: { date: oldest, weightKg: 81, bodyFatPct: null, waistCm: 90 },
    });
    const entries = page.json.entries as { date: string }[];
    const next = await call(
      'a',
      'GET',
      `/api/me/measurements?before=${entries[entries.length - 1]?.date ?? ''}`,
    );
    expect(next.json.entries).toEqual([
      { date: oldest, weightKg: 81, bodyFatPct: null, waistCm: 90 },
    ]);
  }, 60_000);

  it('GET /:date gives null for none, 400 for a bad date, and never another person', async () => {
    await weigh('a', TODAY, { weightKg: 80 });
    expect((await call('a', 'GET', '/api/me/measurements/2026-01-01')).json).toEqual({
      entry: null,
    });
    expect((await call('a', 'GET', '/api/me/measurements/nope')).status).toBe(400);
    expect((await call('a', 'GET', '/api/me/measurements?before=nope')).status).toBe(400);
    for (const who of ['b', 'c'] as const) {
      expect((await call(who, 'GET', `/api/me/measurements/${TODAY}`)).json).toEqual({
        entry: null,
      });
    }
  });
});

describe('025b2 review: GET /api/me/estimates/targets', () => {
  const personOf = (who: Who) => ({ a: hh.ids.personA, b: hh.ids.personB, c: hh.ids.personC })[who];
  const sdbOf = async (who: Who) => scopedDb(t.db, await scopeForPerson(t.db, personOf(who)));

  it('says there is no plan when the caller has none', async () => {
    const r = await call('a', 'GET', '/api/me/estimates/targets');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({ plan: false });
  });

  it("returns the caller's own plan targets as-is, and only to the caller", async () => {
    await seedActivePlan(await sdbOf('a'), SYNTHETIC_PLAN, '2026-01-05');
    const r = await call('a', 'GET', '/api/me/estimates/targets');
    expect(r.status).toBe(200);
    const days = (r.json as { days: Record<string, Record<string, { plan: unknown }>> }).days;
    expect(days.rest?.kcal?.plan).toEqual(SYNTHETIC_PLAN.daily.rest.kcal);
    expect(days.rest?.proteinG?.plan).toEqual(SYNTHETIC_PLAN.daily.rest.proteinG);
    expect(r.text).not.toMatch(/personId|person_id|"id"/);
    // The other member and another household see their own (empty) state, never A's plan.
    for (const who of ['b', 'c'] as const) {
      expect((await call(who, 'GET', '/api/me/estimates/targets')).json).toEqual({ plan: false });
    }
  });
});

describe('auth', () => {
  it('unauthenticated gets 401', async () => {
    for (const path of ['/api/me/measurements', '/api/me/estimate-profile', '/api/me/estimates']) {
      expect((await api(hh.h.app, 'GET', path)).status).toBe(401);
    }
  });

  it('a user without a person gets 403 no_household', async () => {
    const d = createTestAuthApp(t.db, { allowedEmails: ['d@example.com'] });
    const cookie =
      sessionCookie(
        await d.signUp({
          email: 'd@example.com',
          name: 'Pessoa D',
          password: 'senha-sintetica-D4',
        }),
      ) ?? '';
    for (const path of ['/api/me/measurements', '/api/me/estimate-profile', '/api/me/estimates']) {
      const r = await api(d.app, 'GET', path, { cookie });
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: 'no_household' });
    }
  });

  it('cross-origin writes get 403 and write nothing', async () => {
    for (const [method, path, body] of [
      ['PUT', `/api/me/measurements/${TODAY}`, { weightKg: 80 }],
      ['PUT', '/api/me/estimate-profile', G1],
      ['POST', '/api/me/estimates/review', { confirmed: true }],
    ] as const) {
      const r = await api(hh.h.app, method, path, {
        cookie: hh.cookies.a,
        origin: 'https://evil.example',
        body,
      });
      expect(r.status).toBe(403);
    }
    expect(await allRows()).toBe('[]');
  });
});
