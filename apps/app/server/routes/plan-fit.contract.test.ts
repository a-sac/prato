/**
 * Contract tests for `/api/me/plan-fit*` (spec 025d). PGlite through `app.request()`; synthetic
 * plans and measurements only. H1 = A (owner) + B (partner), H2 = C (owner). A movable clock
 * starts on 2026-12-02 in Lisbon. A's synthetic plan sits far below 025b's estimate for the golden
 * profile G1 (male, 180 cm, 80 kg, seated, four 60-minute crossfit days), so both the energy and
 * the protein signal raise on the 21st day.
 */
import {
  addDays,
  type IsoDate,
  type PlanRulesContent,
  projectPlanFitForPeer,
  visibleFacets,
} from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYNTHETIC_PLAN } from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { createTestAuthApp, sessionCookie } from '../auth/test/harness.ts';
import { scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { readPlanFit } from '../plan-fit/store.ts';
import { PLAN_FIT_BODY_LIMIT } from './plan-fit.ts';

const DAY0: IsoDate = '2026-12-02';
let now = new Date(`${DAY0}T10:00:00Z`);
const goTo = (day: number) => {
  now = new Date(`${addDays(DAY0, day)}T10:00:00Z`);
};

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  goTo(0);
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock: () => now } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b' | 'c';
type Method = 'GET' | 'POST' | 'PUT';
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

const target = (min: number, max: number) =>
  ({ min, max, source: 'dietitian', reviewStatus: 'confirmedByDietitian' }) as const;

/** Far below G1's estimate on both day types (energy and protein). */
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

const personOf = (who: Who) =>
  who === 'a' ? hh.ids.personA : who === 'b' ? hh.ids.personB : hh.ids.personC;

async function seedPlan(who: Who, content: PlanRulesContent = LOW_PLAN) {
  const sdb = scopedDb(t.db, await scopeForPerson(t.db, personOf(who)));
  await seedActivePlan(sdb, content, '2026-11-01');
}

async function seedEstimate(who: Who) {
  expect((await call(who, 'PUT', '/api/me/estimate-profile', G1)).status).toBe(200);
}

/** A divergent person: plan, profile and a weighing. */
async function seedDivergent(who: Who) {
  await seedPlan(who);
  await seedEstimate(who);
  const r = await call(who, 'PUT', `/api/me/measurements/${DAY0}`, { weightKg: 80 });
  expect(r.status).toBe(200);
}

const get = (who: Who, path = '/api/me/plan-fit', headers?: Record<string, string>) =>
  call(who, 'GET', path, undefined, headers);
const act = (who: Who, body: unknown) => call(who, 'POST', '/api/me/plan-fit/actions', body);

async function planFitRows(): Promise<{ person_id: string; rev: number; doc: unknown }[]> {
  return t.query('select person_id, rev, doc from plan_fit order by person_id');
}
async function rowOf(who: Who) {
  return (await planFitRows()).find((r) => r.person_id === personOf(who));
}

interface View {
  visible: boolean;
  kinds: string[];
  since: string | null;
  muted: string | null;
}
const viewOf = (r: Reply) => r.json.view as View;

const HIDDEN = { visible: false, kinds: [], since: null, muted: null };

describe('GET /api/me/plan-fit', () => {
  it('without an active plan: hidden, no summary, no row, no-store', async () => {
    const r = await get('a');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({ enabled: true, view: HIDDEN, summary: null });
    expect(await planFitRows()).toEqual([]);
  });

  it('with a plan but no estimate: hidden and no row', async () => {
    await seedPlan('a');
    expect((await get('a')).json).toEqual({ enabled: true, view: HIDDEN, summary: null });
    expect(await planFitRows()).toEqual([]);
  });

  it('records the first observation once; an unchanged GET never writes', async () => {
    await seedDivergent('a');
    const first = await get('a');
    expect(first.status).toBe(200);
    expect(viewOf(first)).toEqual(HIDDEN);
    const summary = first.json.summary as { plan: { version: number }; asOf: string };
    expect(summary.asOf).toBe(DAY0);
    expect(summary.plan.version).toBe(1);
    const row = await rowOf('a');
    expect(row?.rev).toBe(1);
    expect((row?.doc as { timeline: unknown[] }).timeline).toHaveLength(1);
    const before = JSON.stringify(await planFitRows());
    goTo(5);
    await get('a');
    await get('a');
    expect(JSON.stringify(await planFitRows())).toBe(before);
  });

  it('raises energy and protein on the 21st day, never earlier (lazy timeline)', async () => {
    await seedDivergent('a');
    await get('a');
    goTo(19);
    expect(viewOf(await get('a')).visible).toBe(false);
    goTo(20);
    const r = await get('a');
    expect(viewOf(r)).toEqual({
      visible: true,
      kinds: ['energyBelowEstimate', 'proteinBelowEstimate'],
      since: addDays(DAY0, 20),
      muted: null,
    });
    const s = r.json.summary as {
      signals: { kind: string; gapPct: number }[];
      questions: string[];
    };
    expect(s.signals.map((x) => x.kind)).toEqual(['energyBelowEstimate', 'proteinBelowEstimate']);
    for (const x of s.signals) expect(x.gapPct % 5).toBe(0);
    expect(s.questions).toEqual(['trainingLoadAccounted', 'energyForTraining', 'proteinRange']);
    expect(((await rowOf('a'))?.doc as { timeline: unknown[] }).timeline).toHaveLength(1);
  });

  it('a plan change resets the signals and is recorded as a new observation', async () => {
    await seedDivergent('a');
    await get('a');
    goTo(25);
    expect(viewOf(await get('a')).visible).toBe(true);
    await seedPlan('a', {
      ...LOW_PLAN,
      daily: { ...LOW_PLAN.daily, rest: { ...LOW_PLAN.daily.rest, kcal: target(1500, 1700) } },
    });
    const r = await get('a');
    expect(viewOf(r)).toEqual(HIDDEN);
    expect((r.json.summary as { plan: { version: number } }).plan.version).toBe(2);
    const row = await rowOf('a');
    expect((row?.doc as { timeline: unknown[] }).timeline).toHaveLength(2);
    expect(row?.rev).toBe(2);
  });

  it('a stored document that fails validation is a 500 and is never overwritten', async () => {
    await seedDivergent('a');
    await get('a');
    await t.query(
      `update plan_fit set doc = '{"v":2}'::jsonb where person_id = '${hh.ids.personA}'`,
    );
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      logs.push(a.map(String).join(' '));
    });
    const r = await get('a');
    expect(r.status).toBe(500);
    expect((await act('a', { action: 'snooze' })).status).toBe(500);
    expect((await rowOf('a'))?.doc).toEqual({ v: 2 });
    expect(logs.join('\n')).toContain('plan_fit_stored_invalid');
  });
});

describe('POST /api/me/plan-fit/actions', () => {
  async function raised() {
    await seedDivergent('a');
    await get('a');
    goTo(20);
    expect(viewOf(await get('a')).visible).toBe(true);
  }

  it('snooze hides the card for 28 days, then it shows again', async () => {
    await raised();
    const r = await act('a', { action: 'snooze' });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(viewOf(r)).toMatchObject({ visible: false, muted: 'snoozed' });
    goTo(20 + 27);
    expect(viewOf(await get('a')).muted).toBe('snoozed');
    goTo(20 + 28);
    expect(viewOf(await get('a'))).toMatchObject({ visible: true, muted: null });
  });

  it('reviewed mutes until the plan version changes', async () => {
    await raised();
    const r = await act('a', { action: 'reviewed' });
    expect(viewOf(r)).toMatchObject({ visible: false, muted: 'reviewed' });
    goTo(60);
    expect(viewOf(await get('a')).muted).toBe('reviewed');
    const ack = ((await rowOf('a'))?.doc as { prefs: { ack: unknown } }).prefs.ack;
    expect(ack).toEqual({
      kind: 'reviewed',
      planVersion: 1,
      kinds: ['energyBelowEstimate', 'proteinBelowEstimate'],
    });
  });

  it('reviewed with nothing raised is a 409 and writes nothing', async () => {
    await seedDivergent('a');
    await get('a');
    const before = JSON.stringify(await planFitRows());
    const r = await act('a', { action: 'reviewed' });
    expect(r.status).toBe(409);
    expect(r.json).toEqual({ code: 'PLAN_FIT_CONFLICT' });
    expect(JSON.stringify(await planFitRows())).toBe(before);
  });

  it('disable and enable flip the switch and keep the acknowledgement', async () => {
    await raised();
    await act('a', { action: 'snooze' });
    const off = await act('a', { action: 'disable' });
    expect(off.json.enabled).toBe(false);
    expect(viewOf(off).muted).toBe('disabled');
    expect((await get('a')).json.enabled).toBe(false);
    const on = await act('a', { action: 'enable' });
    expect(on.json.enabled).toBe(true);
    expect(viewOf(on).muted).toBe('snoozed');
    // A repeated action writes nothing.
    const before = JSON.stringify(await planFitRows());
    await act('a', { action: 'enable' });
    expect(JSON.stringify(await planFitRows())).toBe(before);
  });

  it('disable without a plan stores the switch; enable back to the default needs no new row', async () => {
    expect((await act('a', { action: 'enable' })).json).toEqual({
      enabled: true,
      view: HIDDEN,
      summary: null,
    });
    expect(await planFitRows()).toEqual([]);
    expect((await act('a', { action: 'disable' })).json.enabled).toBe(false);
    expect((await get('a')).json).toEqual({
      enabled: false,
      view: { ...HIDDEN, muted: 'disabled' },
      summary: null,
    });
  });

  it.each([
    ['an unknown action', { action: 'delete' }],
    ['a forged person id', { action: 'snooze', personId: '00000000-0000-4000-8000-000000000000' }],
    ['an array', [{ action: 'snooze' }]],
    ['an empty body', undefined],
    ['a number action', { action: 1 }],
  ])('rejects %s with a code-only 400', async (_label, body) => {
    await raised();
    const before = JSON.stringify(await planFitRows());
    const r = await act('a', body ?? '');
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ code: 'PLAN_FIT_INVALID' });
    expect(JSON.stringify(await planFitRows())).toBe(before);
  });

  it('rejects malformed JSON and a body over the limit', async () => {
    const bad = await api(hh.h.app, 'POST', '/api/me/plan-fit/actions', {
      cookie: hh.cookies.a,
      body: '{"action":',
      headers: { 'content-type': 'application/json' },
    });
    expect(bad.status).toBe(400);
    const big = await act('a', { action: 'snooze', pad: 'x'.repeat(PLAN_FIT_BODY_LIMIT) });
    expect(big.status).toBe(413);
  });
});

describe('privacy (025d): H1 = A + B, H2 = C', () => {
  /** Every value of A's raised state a leak would carry: kinds, dates and summary numbers. */
  async function aSecrets(): Promise<string[]> {
    const r = await get('a');
    const s = r.json.summary as {
      dayTypes: Record<string, Record<string, unknown>>;
      signals: { since: string }[];
    };
    const numbers = Object.values(s.dayTypes).flatMap((d) =>
      Object.values(d).flatMap((v) => (Array.isArray(v) ? (v as unknown[]) : [v])),
    );
    return [
      'energyBelowEstimate',
      'proteinBelowEstimate',
      ...s.signals.map((x) => x.since),
      ...numbers.filter((n): n is number => typeof n === 'number' && n > 100).map(String),
    ];
  }

  async function aRaised() {
    await seedDivergent('a');
    await get('a');
    goTo(20);
    expect(viewOf(await get('a')).visible).toBe(true);
  }

  it("B's and C's calls never show, create or change A's row, whatever id they forge", async () => {
    await aRaised();
    const secrets = await aSecrets();
    const before = JSON.stringify(await rowOf('a'));
    const logs: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
        logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
      });
    }
    const forged = hh.ids.personA;
    const replies: Reply[] = [];
    for (const who of ['b', 'c'] as const) {
      replies.push(
        await get(who),
        await get(who, `/api/me/plan-fit?personId=${forged}`),
        await get(who, '/api/me/plan-fit', { 'x-person-id': forged }),
        await act(who, { action: 'snooze', personId: forged }),
        await act(who, { action: 'reviewed' }),
        await act(who, { action: 'disable' }),
        await act(who, { action: 'enable' }),
      );
    }
    for (const r of replies) {
      for (const s of secrets) expect(r.text).not.toContain(s);
      expect(r.text).not.toContain(forged);
    }
    expect(JSON.stringify(await rowOf('a'))).toBe(before);
    // B has no profile: their GETs never created a row (only their own switch writes did).
    for (const s of secrets) expect(logs.join('\n')).not.toContain(s);
  });

  it("B's GET never creates a row", async () => {
    await aRaised();
    await get('b');
    await get('b');
    expect(await rowOf('b')).toBeUndefined();
  });

  it("B's responses are byte-identical whether or not A's plan fit is raised (twin run)", async () => {
    const run = async (): Promise<string[]> => {
      const out: string[] = [];
      for (const r of [
        await get('b'),
        await act('b', { action: 'snooze' }),
        await act('b', { action: 'reviewed' }),
        await get('b'),
      ])
        out.push(`${String(r.status)} ${r.text}`);
      return out;
    };
    goTo(20);
    const quiet = await run();
    await t.query('delete from plan_fit');
    goTo(0);
    await aRaised();
    expect(await run()).toEqual(quiet);
  });

  it("with A sharing everything, B's peer view is only the raised energy/protein kinds", async () => {
    await aRaised();
    const a = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    const all = {
      personalMeals: true,
      portions: true,
      plan: true,
      goals: true,
      logs: true,
      supplements: true,
      training: true,
      measurements: 'full',
    } as const;
    await a.setSharing(all);
    const b = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personB));
    expect(await b.peer.select('plan_fit')).toEqual({ shared: false });
    const status = (await readPlanFit(a, addDays(DAY0, 20))).status;
    const peer = projectPlanFitForPeer(status, visibleFacets(hh.ids.personB, hh.ids.personA, all));
    expect(peer).toEqual({
      kinds: [
        { kind: 'energyBelowEstimate', since: addDays(DAY0, 20) },
        { kind: 'proteinBelowEstimate', since: addDays(DAY0, 20) },
      ],
    });
  });
});

describe('auth', () => {
  it('unauthenticated GET and POST get 401', async () => {
    expect((await api(hh.h.app, 'GET', '/api/me/plan-fit')).status).toBe(401);
    const r = await api(hh.h.app, 'POST', '/api/me/plan-fit/actions', {
      body: { action: 'snooze' },
    });
    expect(r.status).toBe(401);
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
    const r = await api(d.app, 'GET', '/api/me/plan-fit', { cookie });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'no_household' });
  });

  it('a cross-origin POST gets 403 and leaves plan_fit unchanged', async () => {
    await seedDivergent('a');
    await get('a');
    goTo(20);
    expect(viewOf(await get('a')).visible).toBe(true);
    const before = JSON.stringify(await planFitRows());
    const r = await api(hh.h.app, 'POST', '/api/me/plan-fit/actions', {
      cookie: hh.cookies.a,
      origin: 'https://evil.example',
      body: { action: 'snooze' },
    });
    expect(r.status).toBe(403);
    expect(JSON.stringify(await planFitRows())).toBe(before);
    expect(viewOf(await get('a')).muted).toBeNull();
  });
});
