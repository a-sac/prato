/**
 * Spec 025b3 contract and privacy: the per-person `body` MCP tool (`status`, `measure`) through
 * the real `/mcp` route with tokens from the scripted OAuth flow. A and B in H1, C in H2. Claude
 * records measurements (source `claude`) and the estimate profile, reads the caller's own estimate
 * ranges, and can never set the dietitian-review status. Synthetic values only.
 */
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { putMeasurement, putProfile, setReview } from '../measurements/store.ts';
import { estimateTokens } from './__tests__/tokens.ts';
import { bodyResult } from './tools/body.ts';
import { connectMcp, seedMcpWorld, textOf, type McpWorld } from './test/mcp-client.ts';

/**
 * Spec 025b3 set 200; the input it specifies costs ~185 with the SDK's `$schema` and annotations
 * before any description, so the definition measures ~260 (ADR-107, as ADR-088 for `log`).
 */
const BODY_DEF_BUDGET = 260;
const STATUS_BRIEF_BUDGET = 250;

let t: TestDb;
let w: McpWorld;

/** Wednesday 2026-12-02 in Lisbon: G1's age is 2026 − 1990 − 0.5 = 35.5. */
const TODAY = '2026-12-02';
let now = Date.UTC(2026, 11, 2, 10, 0, 0);
const clock = () => new Date(now);

const G1 = {
  sex: 'male',
  birthYear: 1990,
  heightCm: 180,
  dailyActivity: 'seated',
  trainingDay: [{ kind: 'crossfit', minutes: 60, intensity: 'vigorous' }],
  trainingDaysPerWeek: 4,
};

beforeAll(async () => {
  t = await createTestDb();
  w = await seedMcpWorld(t.db, { clock });
});
afterAll(async () => {
  await t.close();
});
let logLines: string[] = [];
beforeEach(async () => {
  logLines = [];
  const keep = (...a: unknown[]) => {
    logLines.push(a.map(String).join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(keep);
  vi.spyOn(console, 'error').mockImplementation(keep);
  vi.spyOn(console, 'warn').mockImplementation(keep);
  await t.query('delete from body_measurement');
  await t.query('delete from estimate_profile');
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Who = 'a' | 'b' | 'c';
const appOf = (who: Who) => (who === 'c' ? w.hc.app : w.h.app);
const personOf = (who: Who) =>
  who === 'a' ? w.ids.personA : who === 'b' ? w.ids.personB : w.ids.personC;

interface CallResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

/** One tool call on its own connection; the clock moves a minute on, past the rate-limit window. */
async function call(who: Who, args: Record<string, unknown>) {
  now += 61_000;
  const client = await connectMcp(appOf(who), w.tokens[who]);
  try {
    const r = (await client.callTool({ name: 'body', arguments: args })) as CallResult;
    const text = r.content.map((c) => c.text ?? '').join('');
    let json: Record<string, unknown> = {};
    try {
      json = textOf(r) as Record<string, unknown>;
    } catch {
      // SDK input-validation errors are plain text.
    }
    return { isError: r.isError === true, text, json };
  } finally {
    await client.close();
  }
}
const status = (who: Who, detail?: 'full') =>
  call(who, { action: 'status', ...(detail ? { detail } : {}) });
const measure = (who: Who, args: Record<string, unknown>) =>
  call(who, { action: 'measure', ...args });

const sdbOf = async (who: Who) => scopedDb(t.db, await scopeForPerson(t.db, personOf(who)));

/** Every measurement and profile row, as JSON, for "wrote nothing" checks. */
const rows = async () =>
  JSON.stringify(
    await t.query(
      `select 'm' as k, to_jsonb(m) - 'created_at' - 'updated_at' as r from body_measurement m
       union all select 'p', to_jsonb(p) - 'created_at' - 'updated_at' from estimate_profile p
       order by 1, 2`,
    ),
  );

async function seedA(): Promise<void> {
  const a = await sdbOf('a');
  expect((await putProfile(a, G1, TODAY)).ok).toBe(true);
  expect((await putMeasurement(a, '2026-12-01', { weightKg: 80 }, TODAY, 'app')).ok).toBe(true);
}

describe('025b3 tools/list: body', () => {
  it('two actions, strict input, annotations and a definition within 260 tokens', async () => {
    const client = await connectMcp(w.h.app, w.tokens.a);
    try {
      const { tools } = await client.listTools();
      const tool = tools.find((x) => x.name === 'body');
      expect(tool).toBeDefined();
      expect(tool?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      const action = tool?.inputSchema.properties?.action as { enum?: string[] };
      expect(action.enum).toEqual(['status', 'measure']);
      expect(tool?.description).toMatch(/dietitian/);
      expect(estimateTokens(JSON.stringify(tool))).toBeLessThanOrEqual(BODY_DEF_BUDGET);
    } finally {
      await client.close();
    }
  });

  it('the athlete tool is gone (replaced by body)', async () => {
    const client = await connectMcp(w.h.app, w.tokens.a);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((x) => x.name)).not.toContain('athlete');
    } finally {
      await client.close();
    }
  });
});

describe('025b3 status', () => {
  it('asks for input before a profile and a weight exist', async () => {
    const r = await status('a');
    expect(r.isError).toBe(false);
    expect(r.json).toEqual({
      v: 1,
      status: 'needsInput',
      missing: ['profile', 'weight'],
      lastEntry: null,
    });
  });

  it('gives the G1 ranges, pending review and the last entry date, within 250 tokens', async () => {
    await seedA();
    const r = await status('a');
    expect(r.json).toEqual({
      v: 1,
      status: 'ok',
      review: 'pending',
      rest: { kcal: [2450, 3020], proteinG: [125, 180] },
      training: { kcal: [2850, 3540], proteinG: [125, 180] },
      flags: ['ageExtrapolated'],
      lastEntry: '2026-12-01',
    });
    expect(estimateTokens(r.text)).toBeLessThanOrEqual(STATUS_BRIEF_BUDGET);
  });

  it('shows the body-fat reading age when one is used', async () => {
    await seedA();
    const a = await sdbOf('a');
    await putMeasurement(a, '2026-11-21', { bodyFatPct: 20 }, TODAY, 'app');
    const r = await status('a');
    expect(r.json.bodyFatDays).toBe(10);
  });

  it('shows confirmedByDietitian only after the person confirmed it in the app', async () => {
    await seedA();
    const a = await sdbOf('a');
    expect((await setReview(a, true, TODAY)).ok).toBe(true);
    expect((await status('a')).json.review).toBe('confirmedByDietitian');
  });

  it('full adds bmr, basis, the stored profile and recent entries', async () => {
    await seedA();
    const r = await status('a', 'full');
    expect(r.json).toMatchObject({
      status: 'ok',
      bmr: { methods: ['msj', 'tenHaaf'] },
      basis: { weightKg: 80, weightDate: '2026-12-01' },
      profile: { ...G1, goal: null, sportContext: null },
      entries: [{ date: '2026-12-01', weightKg: 80, bodyFatPct: null, waistCm: null }],
    });
    expect(r.json).not.toHaveProperty('reviewKey');
  });

  it('rejects measure arguments on status as badShape', async () => {
    const r = await status('a').then(() => call('a', { action: 'status', weightKg: 80 }));
    expect(r.isError).toBe(true);
    expect(r.json).toMatchObject({ ok: false, error: 'invalid' });
    expect(r.json.issues).toEqual([{ code: 'badShape', path: 'weightKg' }]);
  });
});

describe('025b3 measure', () => {
  it('records a measurement for today by default, with source claude, and returns the status', async () => {
    const a = await sdbOf('a');
    await putProfile(a, G1, TODAY);
    const r = await measure('a', { weightKg: 80, waistCm: 85.5 });
    expect(r.isError).toBe(false);
    expect(r.json).toMatchObject({
      ok: true,
      saved: { date: TODAY, weightKg: 80, bodyFatPct: null, waistCm: 85.5 },
      profile: false,
      estimate: { status: 'ok', review: 'pending', lastEntry: TODAY },
    });
    expect(
      await t.query(
        'select person_id::text, measured_on::text, weight_g, source from body_measurement',
      ),
    ).toEqual([
      { person_id: w.ids.personA, measured_on: TODAY, weight_g: 80000, source: 'claude' },
    ]);
  });

  it('updates the entry of the same day (one per day)', async () => {
    await measure('a', { date: '2026-11-30', weightKg: 80 });
    await measure('a', { date: '2026-11-30', weightKg: 79.5 });
    expect(await t.query('select weight_g from body_measurement')).toEqual([{ weight_g: 79500 }]);
  });

  it('merges per value: a one-value measure keeps the day’s other app-entered values', async () => {
    const a = await sdbOf('a');
    await putProfile(a, G1, TODAY);
    const app = { weightKg: 80, bodyFatPct: 20, waistCm: 85 };
    expect((await putMeasurement(a, '2026-12-01', app, TODAY, 'app')).ok).toBe(true);
    const r = await measure('a', { date: '2026-12-01', waistCm: 86 });
    expect(r.json).toMatchObject({
      ok: true,
      saved: { date: '2026-12-01', weightKg: 80, bodyFatPct: 20, waistCm: 86 },
      estimate: { status: 'ok' },
    });
    expect(
      await t.query('select weight_g, body_fat_permille, waist_mm from body_measurement'),
    ).toEqual([{ weight_g: 80000, body_fat_permille: 200, waist_mm: 860 }]);
  });

  it('keeps both values when two measures of the same day run in parallel', async () => {
    const a = await sdbOf('a');
    const deps = { sdb: () => Promise.resolve(a), clock, timeZone: 'Europe/Lisbon' };
    const date = '2026-12-01';
    const [r1, r2] = await Promise.all([
      bodyResult(deps, { action: 'measure', date, weightKg: 80 }),
      bodyResult(deps, { action: 'measure', date, bodyFatPct: 20 }),
    ]);
    expect([r1.isError, r2.isError]).toEqual([undefined, undefined]);
    expect(await t.query('select weight_g, body_fat_permille from body_measurement')).toEqual([
      { weight_g: 80000, body_fat_permille: 200 },
    ]);
  });

  it('keeps both fields when two profile measures run in parallel', async () => {
    const a = await sdbOf('a');
    await putProfile(a, G1, TODAY);
    const deps = { sdb: () => Promise.resolve(a), clock, timeZone: 'Europe/Lisbon' };
    await Promise.all([
      bodyResult(deps, { action: 'measure', profile: { dailyActivity: 'mixed' } }),
      bodyResult(deps, { action: 'measure', profile: { heightCm: 181 } }),
    ]);
    expect(await t.query('select daily_activity, height_mm from estimate_profile')).toEqual([
      { daily_activity: 'mixed', height_mm: 1810 },
    ]);
  });

  it('saves the profile, keeping the stored goal and fields not sent', async () => {
    const a = await sdbOf('a');
    await putProfile(a, { ...G1, goal: 'performance', sportContext: 'CrossFit' }, TODAY);
    const r = await measure('a', { profile: { dailyActivity: 'mixed' } });
    expect(r.json).toMatchObject({ ok: true, saved: null, profile: true });
    expect(await t.query('select daily_activity, goal, birth_year from estimate_profile')).toEqual([
      { daily_activity: 'mixed', goal: 'performance', birth_year: 1990 },
    ]);
  });

  it('records a profile and a weight in one call', async () => {
    const r = await measure('a', { weightKg: 80, date: '2026-12-01', profile: G1 });
    expect(r.json).toMatchObject({
      ok: true,
      profile: true,
      estimate: { status: 'ok', rest: { kcal: [2450, 3020] } },
    });
  });

  it('invalid values give codes and paths and write nothing', async () => {
    const before = await rows();
    const cases: [Record<string, unknown>, string[]][] = [
      [{ weightKg: 300 }, ['outOfBounds@weightKg']],
      [{ weightKg: 80.05 }, ['badStep@weightKg']],
      [{ date: '2099-01-01', weightKg: 80 }, ['futureDate@date']],
      [{}, ['emptyMeasurement@']],
      [{ weightKg: 80, profile: { ...G1, birthYear: 2015 } }, ['outOfBounds@profile.birthYear']],
      [
        { profile: { ...G1, trainingDaysPerWeek: 0 } },
        ['inconsistent@profile.trainingDaysPerWeek'],
      ],
    ];
    for (const [args, want] of cases) {
      const r = await measure('a', args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      const issues = r.json.issues as { code: string; path: string }[];
      expect(
        issues.map((i) => `${i.code}@${i.path}`),
        JSON.stringify(args),
      ).toEqual(want);
    }
    expect(await rows()).toBe(before);
  });

  it('an incomplete first profile returns the shape', async () => {
    const r = await measure('a', { profile: { sex: 'male' } });
    expect(r.isError).toBe(true);
    expect(typeof r.json.shape).toBe('string');
    expect(await rows()).toBe('[]');
  });

  it('rejects unknown profile keys (a smuggled review) as badShape at profile', async () => {
    const r = await measure('a', { profile: { ...G1, review: { key: 'x', weightKg: 80 } } });
    expect(r.isError).toBe(true);
    expect(r.json.issues).toEqual([{ code: 'badShape', path: 'profile' }]);
    expect(await rows()).toBe('[]');
  });

  it('an oversized profile gives one small error within the brief budget', async () => {
    const huge = { ...G1, trainingDay: Array.from({ length: 1000 }, () => ({})) };
    const many = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [`k${'x'.repeat(50)}${String(i)}`, 1]),
    );
    for (const profile of [huge, { ...G1, ...many }]) {
      const r = await measure('a', { profile });
      expect(r.isError).toBe(true);
      expect((r.json.issues as unknown[]).length).toBe(1);
      expect(r.text).not.toContain('xxxxx');
      expect(estimateTokens(r.text)).toBeLessThanOrEqual(800);
    }
    expect(await rows()).toBe('[]');
  });
});

describe('025b3 review status is app-only', () => {
  it('review, confirmed, reviewStatus or source arguments are rejected', async () => {
    await seedA();
    const before = await rows();
    for (const extra of [
      { review: true },
      { confirmed: true },
      { reviewStatus: 'confirmedByDietitian' },
      { source: 'app' },
    ]) {
      const r = await measure('a', { weightKg: 80, ...extra });
      expect(r.isError).toBe(true);
      expect(r.text).toContain('Input validation error');
    }
    expect(await rows()).toBe(before);
  });

  it('a weighing within 2 kg keeps a confirmation; a profile change from Claude resets it', async () => {
    await seedA();
    await setReview(await sdbOf('a'), true, TODAY);
    const kept = await measure('a', { weightKg: 81 });
    expect((kept.json.estimate as { review: string }).review).toBe('confirmedByDietitian');
    const reset = await measure('a', { profile: { dailyActivity: 'onFeet' } });
    expect((reset.json.estimate as { review: string }).review).toBe('pending');
    // Reverting does not bring the confirmation back (025b AC9).
    const back = await measure('a', { profile: { dailyActivity: 'seated' } });
    expect((back.json.estimate as { review: string }).review).toBe('pending');
  });

  it('the body tool never calls setReview', () => {
    const src = readFileSync(new URL('./tools/body.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/setReview/);
  });
});

describe('025b3 privacy', () => {
  it('B and C never see A’s data, and their responses are the same with or without it', async () => {
    const bBefore = (await status('b', 'full')).text;
    const cBefore = (await status('c', 'full')).text;
    await measure('a', { weightKg: 80, date: '2026-12-01', profile: G1 });
    expect((await status('a')).json.status).toBe('ok');
    const bAfter = (await status('b', 'full')).text;
    const cAfter = (await status('c', 'full')).text;
    expect(bAfter).toBe(bBefore);
    expect(cAfter).toBe(cBefore);
    for (const leak of ['2026-12-01', '80', w.ids.personA]) {
      expect(bAfter).not.toContain(leak);
      expect(cAfter).not.toContain(leak);
    }
  });

  it('a forged personId is rejected and writes nothing', async () => {
    const r = await measure('b', { weightKg: 70, personId: w.ids.personA });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('Input validation error');
    expect(await rows()).toBe('[]');
  });

  it('B’s measure writes only B’s rows', async () => {
    await seedA();
    await measure('b', { weightKg: 64.2 });
    const owners = await t.query<{ person_id: string; weight_g: number }>(
      'select person_id::text, weight_g from body_measurement order by weight_g',
    );
    expect(owners).toEqual([
      { person_id: w.ids.personB, weight_g: 64200 },
      { person_id: w.ids.personA, weight_g: 80000 },
    ]);
  });

  it('logs never carry a value or a date', async () => {
    await measure('a', { weightKg: 83.7, bodyFatPct: 17.3, date: '2026-11-28', profile: G1 });
    await status('a', 'full');
    await measure('a', { weightKg: 999 });
    const all = logLines.join('\n');
    for (const v of ['83.7', '17.3', '2026-11-28', '999', '1990']) expect(all).not.toContain(v);
  });
});
