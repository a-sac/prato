/**
 * Spec 025d: the caller's plan fit in the MCP `context` digest. Brief carries `pending.planReview`
 * only while the card is visible; `full` adds `planFit` even while muted; the MCP path never
 * writes. B's digest carries nothing of A's. Synthetic plans and measurements only.
 */
import { addDays, type IsoDate, type PlanRulesContent } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYNTHETIC_PLAN } from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api } from '../http/test/api.ts';
import { putMeasurement, putProfile } from '../measurements/store.ts';
import { connectMcp, seedMcpWorld, textOf, type McpWorld } from './test/mcp-client.ts';

const DAY0: IsoDate = '2026-12-02';
let now = new Date(`${DAY0}T10:00:00Z`);
const goTo = (day: number) => {
  now = new Date(`${addDays(DAY0, day)}T10:00:00Z`);
};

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
let w: McpWorld;

beforeEach(async () => {
  goTo(0);
  t = await createTestDb();
  w = await seedMcpWorld(t.db, { clock: () => now });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const a = scopedDb(t.db, await scopeForPerson(t.db, w.ids.personA));
  await seedActivePlan(a, LOW_PLAN, '2026-11-01');
  expect((await putProfile(a, G1, DAY0)).ok).toBe(true);
  expect((await putMeasurement(a, DAY0, { weightKg: 80 }, DAY0, 'app')).ok).toBe(true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

interface Digest {
  pending: unknown[];
  planFit?: { kinds: string[]; muted: string | null; summary: { asOf: string } | null };
}

async function context(who: 'a' | 'b', detail?: 'full'): Promise<{ text: string; d: Digest }> {
  const client = await connectMcp(w.h.app, w.tokens[who]);
  try {
    const res = await client.callTool({
      name: 'context',
      arguments: detail ? { detail } : {},
    });
    expect(res.isError).toBeFalsy();
    const d = textOf(res) as Digest;
    return { text: JSON.stringify(d), d };
  } finally {
    await client.close();
  }
}

const appGet = (who: 'a' | 'b') =>
  api(w.h.app, 'GET', '/api/me/plan-fit', { cookie: w.cookies[who] });
const appAct = (who: 'a' | 'b', action: string) =>
  api(w.h.app, 'POST', '/api/me/plan-fit/actions', { cookie: w.cookies[who], body: { action } });
const rows = () =>
  t.query<{ person_id: string; rev: number; doc: unknown }>('select * from plan_fit');

const RAISED = {
  k: 'planReview',
  why: ['energyBelowEstimate', 'proteinBelowEstimate'],
  weeks: 3,
};

describe('context: plan fit (025d)', () => {
  it('brief: pending.planReview while visible; the MCP path never writes', async () => {
    expect((await appGet('a')).status).toBe(200);
    goTo(19);
    expect((await context('a')).d.pending).toEqual([]);
    goTo(20);
    const before = JSON.stringify(await rows());
    const { d, text } = await context('a');
    expect(d.pending).toEqual([RAISED]);
    expect(d.planFit).toBeUndefined();
    // Codes and a count only: no plan value, estimate bound, gap or date.
    expect(text).not.toMatch(/since|gapPct|kcal|proteinG|summary/);
    expect(JSON.stringify(await rows())).toBe(before);
  });

  it('full: planFit with kinds, muted and the summary, even while snoozed', async () => {
    await appGet('a');
    goTo(20);
    await appGet('a');
    const full = (await context('a', 'full')).d;
    expect(full.planFit?.kinds).toEqual(['energyBelowEstimate', 'proteinBelowEstimate']);
    expect(full.planFit?.muted).toBeNull();
    expect(full.planFit?.summary?.asOf).toBe(addDays(DAY0, 20));
    expect((await appAct('a', 'snooze')).status).toBe(200);
    expect((await context('a')).d.pending).toEqual([]);
    const muted = (await context('a', 'full')).d;
    expect(muted.planFit?.muted).toBe('snoozed');
    expect(muted.planFit?.kinds).toEqual(['energyBelowEstimate', 'proteinBelowEstimate']);
    expect(muted.planFit?.summary).not.toBeNull();
  });

  it('a person without a row gets none from MCP, in brief or full', async () => {
    goTo(20);
    await context('a');
    const full = (await context('a', 'full')).d;
    expect(full.planFit?.summary?.asOf).toBe(addDays(DAY0, 20));
    expect(full.pending).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("B's digest carries nothing of A's plan fit, brief or full, even with A sharing goals", async () => {
    await appGet('a');
    goTo(20);
    const aFull = (await context('a', 'full')).d;
    // A's plan date and first observation (B's own `today` is A's `since`, so it is not listed).
    const dates = ['2026-11-01', DAY0];
    await t.query(
      `update person set share_goals = true, share_measurements = 'full', share_training = true
       where id = '${w.ids.personA}'`,
    );
    const quietBefore = await rows();
    for (const detail of [undefined, 'full'] as const) {
      const { d, text } = await context('b', detail);
      expect(d.pending).toEqual([]);
      expect(text).not.toMatch(/BelowEstimate|planReview/);
      for (const x of dates) expect(text).not.toContain(x);
      if (detail === 'full') expect(d.planFit).toEqual({ kinds: [], muted: null, summary: null });
    }
    expect(aFull.planFit?.kinds.length).toBe(2);
    expect(await rows()).toEqual(quietBefore);
  });
});
