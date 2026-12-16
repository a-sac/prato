/**
 * Spec 028b contract: `/api/me/food-prefs` (AC6) and the privacy boundary of the `food_prefs`
 * table (AC5, Privacy). PGlite through `app.request()`; H1 = A (owner) + B (partner), H2 = C
 * (owner). Synthetic data only; food ids come from the committed reference catalog.
 */
import { defaultFoodPrefs, type FoodPrefsOp } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYNTHETIC_PLAN } from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { createTestAuthApp, sessionCookie } from '../auth/test/harness.ts';
import { scopedDb } from '../db/scoped.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { PREFS_BODY_LIMIT } from './prefs.ts';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b' | 'c';
const appOf = (who: Who) => (who === 'c' ? hh.hc.app : hh.h.app);
const personOf = (who: Who) => ({ a: hh.ids.personA, b: hh.ids.personB, c: hh.ids.personC })[who];

const PATH = '/api/me/food-prefs';
const get = (who: Who, query = '') =>
  api(appOf(who), 'GET', `${PATH}${query}`, { cookie: hh.cookies[who] });
const post = (
  who: Who,
  body: unknown,
  extra: { query?: string; headers?: Record<string, string> } = {},
) =>
  api(appOf(who), 'POST', `${PATH}/ops${extra.query ?? ''}`, {
    cookie: hh.cookies[who],
    body,
    ...(extra.headers ? { headers: extra.headers } : {}),
  });

/** A's synthetic choices: an allergy, a small-amounts intolerance with cap 1, one excluded food. */
const A_OPS: FoodPrefsOp[] = [
  { op: 'setSensitivity', id: 'peanuts', level: 'allergy' },
  { op: 'setSensitivity', id: 'lactose', level: 'smallOk' },
  { op: 'setSmallOkCap', cap: 1 },
  { op: 'setExcludedFood', foodId: 'tomate', excluded: true },
];

async function prefsRows(): Promise<{ person_id: string; rev: number; doc: unknown }[]> {
  return t.query('select person_id, rev, doc from food_prefs order by person_id');
}

describe('AC6 GET /api/me/food-prefs', () => {
  it('no row: defaults at rev 0, planSlots false, no-store, and nothing is written', async () => {
    const res = await get('a');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ prefs: defaultFoodPrefs(), rev: 0, planSlots: false });
    expect(await prefsRows()).toEqual([]);
  });

  it('planSlots is true when the caller has an active plan, and only for the caller', async () => {
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, hh.ids.personA));
    await seedActivePlan(sdb, SYNTHETIC_PLAN, '2026-01-01');
    expect(((await (await get('a')).json()) as { planSlots: boolean }).planSlots).toBe(true);
    expect(((await (await get('b')).json()) as { planSlots: boolean }).planSlots).toBe(false);
  });

  it('a stored doc that fails to load is a 500 logged as codes only, and is never overwritten', async () => {
    await t.query(
      `insert into food_prefs (person_id, doc, rev) values ('${hh.ids.personA}', '{"v":1,"secret":"§"}', 4)`,
    );
    const before = await prefsRows();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await get('a');
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: 'internal' });
    const w = await post('a', { ops: A_OPS });
    expect(w.status).toBe(500);
    expect(await prefsRows()).toEqual(before);
    const lines = log.mock.calls.map((c) => c.map(String).join(' '));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(l).toMatch(/^prefs_doc_invalid(:[a-zA-Z]+)+$/);
      expect(l).not.toContain('§');
    }
    // B is unaffected by A's broken row.
    expect((await get('b')).status).toBe(200);
  });
});

describe('AC6 POST /api/me/food-prefs/ops', () => {
  it('writes the caller row: 200 { prefs, rev }, then rev + 1, and GET reads it back', async () => {
    const one = await post('a', { ops: A_OPS });
    expect(one.status).toBe(200);
    expect(one.headers.get('cache-control')).toBe('no-store');
    const body = (await one.json()) as { prefs: Record<string, unknown>; rev: number };
    expect(body.rev).toBe(1);
    expect(body.prefs).toMatchObject({
      sensitivities: [
        { id: 'peanuts', level: 'allergy' },
        { id: 'lactose', level: 'smallOk' },
      ],
      excludedFoodIds: ['tomate'],
      smallOkWeeklyCap: 1,
    });
    const two = await post('a', { ops: [{ op: 'setOnboarding', status: 'skipped' }] });
    expect(((await two.json()) as { rev: number }).rev).toBe(2);
    const read = (await (await get('a')).json()) as { prefs: unknown; rev: number };
    expect(read.rev).toBe(2);
    expect(read.prefs).toMatchObject({ onboarding: { status: 'skipped', done: [] } });
    const rows = await prefsRows();
    expect(rows.map((r) => r.person_id)).toEqual([hh.ids.personA]);
  });

  it('an invalid op rejects the whole call: 400 PREFS_INVALID with codes and paths only', async () => {
    await post('a', { ops: [A_OPS[0]] });
    const before = await prefsRows();
    // Each call pairs a valid op with the bad one: the whole call is rejected, nothing is written.
    const cases: [unknown, { code: string; path: string }][] = [
      [
        { op: 'setSensitivity', id: 'lactose', level: 'allergy' },
        { code: 'badLevel', path: 'ops[1].level' },
      ],
      [
        { op: 'setExcludedFood', foodId: 'nao-existe-sintetico', excluded: true },
        { code: 'unknownFood', path: 'ops[1].foodId' },
      ],
      [{ op: 'nope' }, { code: 'badCode', path: 'ops[1].op' }],
      [
        { op: 'setSmallOkCap', cap: 8 },
        { code: 'outOfBounds', path: 'ops[1].cap' },
      ],
      [
        { op: 'setOnboarding', status: 'done', personId: hh.ids.personB },
        { code: 'badShape', path: 'ops[1]' },
      ],
    ];
    for (const [bad, issue] of cases) {
      const res = await post('a', { ops: [A_OPS[1], bad] });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string; issues: Record<string, unknown>[] };
      expect(body.code).toBe('PREFS_INVALID');
      expect(body.issues).toEqual([issue]);
    }
    for (const ops of [[], 'x', Array.from({ length: 21 }, () => A_OPS[0])]) {
      const res = await post('a', { ops });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string; issues: Record<string, unknown>[] };
      expect(body).toEqual({
        code: 'PREFS_INVALID',
        issues: [{ code: expect.any(String) as string, path: 'ops' }],
      });
    }
    expect(await prefsRows()).toEqual(before);
  });

  it('028d: a bad setAvoidTag or setPersonalSlots rejects the whole call and writes nothing', async () => {
    await post('a', { ops: [A_OPS[0]] });
    const before = await prefsRows();
    const cases: [unknown, { code: string; path: string }][] = [
      [
        { op: 'setAvoidTag', tag: 'nao-existe', avoid: true },
        { code: 'badCode', path: 'ops[1].tag' },
      ],
      [
        { op: 'setAvoidTag', tag: 'spicy', avoid: 'yes' },
        { code: 'badShape', path: 'ops[1].avoid' },
      ],
      [
        { op: 'setAvoidTag', tag: 'spicy', avoid: true, personId: hh.ids.personB },
        { code: 'badShape', path: 'ops[1]' },
      ],
      [
        { op: 'setPersonalSlots', slots: ['breakfast'], personId: hh.ids.personB },
        { code: 'badShape', path: 'ops[1]' },
      ],
      [
        { op: 'setPersonalSlots', slots: ['lunch'] },
        { code: 'badCode', path: 'ops[1].slots[0]' },
      ],
      [
        { op: 'setPersonalSlots', slots: ['breakfast', 'breakfast'] },
        { code: 'badOrder', path: 'ops[1].slots[1]' },
      ],
      [
        {
          op: 'setPersonalSlots',
          slots: ['breakfast', 'midMorning', 'afternoonSnack', 'supper', 'breakfast'],
        },
        { code: 'badShape', path: 'ops[1].slots' },
      ],
      [
        { op: 'setPersonalSlots', slots: 'breakfast' },
        { code: 'badShape', path: 'ops[1].slots' },
      ],
    ];
    for (const [bad, issue] of cases) {
      const res = await post('a', { ops: [A_OPS[1], bad] });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: 'PREFS_INVALID', issues: [issue] });
    }
    expect(await prefsRows()).toEqual(before);
  });

  it('strict bodies: unknown keys, malformed JSON and non-objects are PREFS_INVALID and write nothing', async () => {
    const bodies: unknown[] = [
      { ops: A_OPS, personId: hh.ids.personB },
      { ops: A_OPS, householdId: hh.ids.h1 },
      { ops: A_OPS, extra: 1 },
      {},
      [A_OPS],
      null,
    ];
    for (const body of bodies) {
      const res = await post('a', body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        code: 'PREFS_INVALID',
        issues: [{ code: 'badShape', path: 'body' }],
      });
    }
    const raw = await hh.h.app.request(`https://prato.example${PATH}/ops`, {
      method: 'POST',
      headers: {
        origin: 'https://prato.example',
        cookie: hh.cookies.a,
        'content-type': 'application/json',
      },
      body: '{"ops":',
    });
    expect(raw.status).toBe(400);
    expect(await prefsRows()).toEqual([]);
  });

  it(`a body over ${String(PREFS_BODY_LIMIT)} bytes is 413 and writes nothing`, async () => {
    const res = await post('a', { ops: A_OPS, pad: 'x'.repeat(PREFS_BODY_LIMIT) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ code: 'PAYLOAD_TOO_LARGE' });
    expect(await prefsRows()).toEqual([]);
  });

  it('401 without a session, like PATCH /api/me/sharing', async () => {
    for (const [method, path] of [
      ['GET', PATH],
      ['POST', `${PATH}/ops`],
      ['PATCH', '/api/me/sharing'],
    ] as const) {
      const res = await api(
        hh.h.app,
        method,
        path,
        method === 'GET' ? {} : { body: { ops: A_OPS } },
      );
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthenticated' });
    }
  });

  it('a user without a person gets 403 no_household, like PATCH /api/me/sharing', async () => {
    const d = createTestAuthApp(t.db, { allowedEmails: ['d@example.com'] });
    const cookie =
      sessionCookie(
        await d.signUp({
          email: 'd@example.com',
          name: 'Pessoa D',
          password: 'senha-sintetica-D4',
        }),
      ) ?? '';
    const sharing = await api(d.app, 'PATCH', '/api/me/sharing', { cookie, body: { plan: true } });
    for (const res of [
      await api(d.app, 'GET', PATH, { cookie }),
      await api(d.app, 'POST', `${PATH}/ops`, { cookie, body: { ops: A_OPS } }),
    ]) {
      expect(res.status).toBe(sharing.status);
      expect(await res.json()).toEqual({ error: 'no_household' });
    }
    expect(await prefsRows()).toEqual([]);
  });

  it('a cross-origin write gets 403 like PATCH /api/me/sharing and writes nothing', async () => {
    const opts = { cookie: hh.cookies.a, origin: 'https://evil.example' };
    const sharing = await api(hh.h.app, 'PATCH', '/api/me/sharing', {
      ...opts,
      body: { plan: true },
    });
    const res = await api(hh.h.app, 'POST', `${PATH}/ops`, { ...opts, body: { ops: A_OPS } });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe(await sharing.text());
    expect(await prefsRows()).toEqual([]);
  });
});

describe('Privacy (028b)', () => {
  it("A's write changes exactly A's row; B and C read their own defaults", async () => {
    expect((await post('a', { ops: A_OPS })).status).toBe(200);
    const rows = await prefsRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.person_id).toBe(personOf('a'));
    for (const who of ['b', 'c'] as const) {
      expect(await (await get(who)).json()).toEqual({
        prefs: defaultFoodPrefs(),
        rev: 0,
        planSlots: false,
      });
    }
  });

  it('forged person ids in query or header never reach another row (byte-identical answers)', async () => {
    await post('a', { ops: A_OPS });
    const plain = await (await get('b')).text();
    const forged = [
      await get('b', `?personId=${hh.ids.personA}`),
      await api(hh.h.app, 'GET', PATH, {
        cookie: hh.cookies.b,
        headers: { 'x-person-id': hh.ids.personA },
      }),
    ];
    for (const r of forged) expect(await r.text()).toBe(plain);
    const w = await post(
      'b',
      { ops: [{ op: 'setOnboarding', status: 'done' }] },
      { query: `?personId=${hh.ids.personA}` },
    );
    expect(w.status).toBe(200);
    const rows = await prefsRows();
    const aRow = rows.find((r) => r.person_id === hh.ids.personA);
    expect(aRow?.rev).toBe(1);
    expect(rows.find((r) => r.person_id === hh.ids.personB)?.rev).toBe(1);
  });

  it("no response B can read carries A's choices; /api/me and /api/household are byte-identical", async () => {
    const routes = ['/api/me', '/api/household', '/api/household/context', '/api/me/context', PATH];
    const read = async () =>
      Promise.all(
        routes.map(async (p) => (await api(hh.h.app, 'GET', p, { cookie: hh.cookies.b })).text()),
      );
    const before = await read();
    await post('a', {
      ops: [
        ...A_OPS,
        { op: 'setStep', step: 'allergies', done: true },
        { op: 'setOnboarding', status: 'skipped' },
      ],
    });
    const after = await read();
    expect(after).toEqual(before);
    for (const text of after) {
      expect(text).not.toMatch(
        /peanuts|lactose|tomate|"allergy"|"smallOk"|allergies|skipped|"smallOkWeeklyCap":1/,
      );
    }
  });
});
