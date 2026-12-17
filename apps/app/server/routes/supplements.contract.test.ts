/**
 * Contract tests for `/api/me/supplements*` (spec 025f). PGlite through `app.request()`; synthetic
 * data only (made-up names). H1 = A (owner) + B (partner), H2 = C (owner). Fixed clock: Wednesday
 * 2026-12-02 in Lisbon, so the log window is 2026-11-25 … 2026-12-02.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestAuthApp, sessionCookie } from '../auth/test/harness.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { SUPPLEMENTS_BODY_LIMIT } from './supplements.ts';

const NOW = new Date('2026-12-02T10:00:00Z');
const TODAY = '2026-12-02';
const RANDOM_ID = '00000000-0000-4000-8000-00000000abcd';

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
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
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

const spec = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  timing: { at: 'wakeUp' },
  frequency: { kind: 'daily' },
  ...over,
});

async function create(who: Who, name: string, source = 'self', over = {}): Promise<string> {
  const r = await call(who, 'POST', '/api/me/supplements', { spec: spec(name, over), source });
  expect(r.status).toBe(201);
  return (r.json.item as { id: string }).id;
}

/** Every supplement and log row, as JSON, for "wrote nothing" checks. */
async function allRows(): Promise<string> {
  return JSON.stringify(
    await t.query(
      `select 's' as k, to_jsonb(s) as r from supplement s
       union all select 'l', to_jsonb(l) from supplement_log l order by 1, 2`,
    ),
  );
}

describe('CRUD /api/me/supplements', () => {
  it('starts empty, no-store', async () => {
    const r = await call('a', 'GET', '/api/me/supplements');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({ items: [] });
  });

  it('POST creates an item and returns it flat with prescribed and stoppedOn', async () => {
    const r = await call('a', 'POST', '/api/me/supplements', {
      spec: spec('Suplemento A', {
        dose: { amount: 2, unit: 'capsule' },
        timing: { at: 'withMeal', slot: 'lunch' },
        notes: 'Nota sintetica',
      }),
      source: 'dietitian',
    });
    expect(r.status).toBe(201);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const item = r.json.item as Record<string, unknown>;
    expect(item).toEqual({
      id: expect.any(String) as string,
      name: 'Suplemento A',
      dose: { amount: 2, unit: 'capsule' },
      timing: { at: 'withMeal', slot: 'lunch' },
      frequency: { kind: 'daily' },
      notes: 'Nota sintetica',
      source: 'dietitian',
      prescribed: true,
      stoppedOn: null,
      review: { categories: [], conflicts: [] },
    });
    expect((await call('a', 'GET', '/api/me/supplements')).json).toEqual({ items: [item] });
  });

  it('labels only source self as not prescribed', async () => {
    await create('a', 'Suplemento A', 'dietitian');
    await create('a', 'Suplemento B', 'otherProfessional');
    await create('a', 'Suplemento C', 'self');
    const items = (await call('a', 'GET', '/api/me/supplements')).json.items as {
      name: string;
      prescribed: boolean;
    }[];
    expect(items.map((i) => [i.name, i.prescribed])).toEqual([
      ['Suplemento A', true],
      ['Suplemento B', true],
      ['Suplemento C', false],
    ]);
  });

  it('trims name and notes at the boundary before validating', async () => {
    const r = await call('a', 'POST', '/api/me/supplements', {
      spec: spec('  Suplemento A  ', { notes: ' nota ' }),
      source: 'self',
    });
    expect(r.status).toBe(201);
    expect(r.json.item).toMatchObject({ name: 'Suplemento A', notes: 'nota' });
  });

  it('lists active items first, then by name key', async () => {
    const z = await create('a', 'Zeta');
    await create('a', 'beta');
    await create('a', 'Alfa');
    const put = await call('a', 'PUT', `/api/me/supplements/${z}`, {
      spec: spec('Zeta'),
      source: 'self',
      stoppedOn: '2026-11-30',
    });
    expect(put.status).toBe(200);
    expect(put.json.item).toMatchObject({ id: z, stoppedOn: '2026-11-30' });
    await create('a', 'Zeta');
    const items = (await call('a', 'GET', '/api/me/supplements')).json.items as {
      name: string;
      stoppedOn: string | null;
    }[];
    expect(items.map((i) => [i.name, i.stoppedOn])).toEqual([
      ['Alfa', null],
      ['beta', null],
      ['Zeta', null],
      ['Zeta', '2026-11-30'],
    ]);
  });

  it('PUT replaces spec and source, resumes a stopped item', async () => {
    const id = await create('a', 'Suplemento A');
    await call('a', 'PUT', `/api/me/supplements/${id}`, {
      spec: spec('Suplemento A'),
      source: 'self',
      stoppedOn: '2026-12-01',
    });
    const r = await call('a', 'PUT', `/api/me/supplements/${id}`, {
      spec: spec('Suplemento A2', { frequency: { kind: 'weekdays', days: [1, 3] } }),
      source: 'otherProfessional',
      stoppedOn: null,
    });
    expect(r.status).toBe(200);
    expect(r.json.item).toEqual({
      id,
      name: 'Suplemento A2',
      timing: { at: 'wakeUp' },
      frequency: { kind: 'weekdays', days: [1, 3] },
      source: 'otherProfessional',
      prescribed: true,
      stoppedOn: null,
      review: { categories: [], conflicts: [] },
    });
  });

  it('DELETE removes the item and its logs, and is 204 for an unknown id', async () => {
    const id = await create('a', 'Suplemento A');
    expect(
      (await call('a', 'PUT', `/api/me/supplements/${id}/log/${TODAY}`, { status: 'taken' }))
        .status,
    ).toBe(200);
    const d = await call('a', 'DELETE', `/api/me/supplements/${id}`);
    expect(d.status).toBe(204);
    expect(d.text).toBe('');
    expect(await allRows()).toBe('[]');
    expect((await call('a', 'DELETE', `/api/me/supplements/${id}`)).status).toBe(204);
    expect((await call('a', 'DELETE', '/api/me/supplements/not-a-uuid')).status).toBe(204);
  });
});

describe('review notes (025i1)', () => {
  const reviewOf = (r: Reply) =>
    (r.json.item as { review: { categories: string[]; conflicts: unknown[] } }).review;
  const setSens = (who: Who, id: string, level: string) =>
    api(hh.h.app, 'POST', '/api/me/food-prefs/ops', {
      cookie: hh.cookies[who],
      body: { ops: [{ op: 'setSensitivity', id, level }] },
    });

  it('POST, PUT and GET carry category ids for a self item only', async () => {
    const r = await call('a', 'POST', '/api/me/supplements', {
      spec: spec('Ferro'),
      source: 'self',
    });
    expect(reviewOf(r)).toEqual({ categories: ['iron'], conflicts: [] });
    const id = (r.json.item as { id: string }).id;
    const put = await call('a', 'PUT', `/api/me/supplements/${id}`, {
      spec: spec('Ferro'),
      source: 'dietitian',
      stoppedOn: null,
    });
    expect(reviewOf(put).categories).toEqual([]);
    await call('a', 'PUT', `/api/me/supplements/${id}`, {
      spec: spec('Ferro'),
      source: 'self',
      stoppedOn: null,
    });
    const list = (await call('a', 'GET', '/api/me/supplements')).json.items as {
      review: unknown;
    }[];
    expect(list.map((i) => i.review)).toEqual([{ categories: ['iron'], conflicts: [] }]);
  });

  it("conflicts use only the caller's own sensitivities, never the peer's", async () => {
    expect((await setSens('a', 'fish', 'allergy')).status).toBe(200);
    const a = await call('a', 'POST', '/api/me/supplements', {
      spec: spec('Óleo de peixe'),
      source: 'dietitian',
    });
    expect(reviewOf(a)).toEqual({
      categories: [],
      conflicts: [{ sensitivity: 'fish', level: 'allergy' }],
    });
    const b = await call('b', 'POST', '/api/me/supplements', {
      spec: spec('Óleo de peixe'),
      source: 'self',
    });
    expect(reviewOf(b).conflicts).toEqual([]);
    const listB = (await call('b', 'GET', '/api/me/supplements')).json.items as {
      review: { conflicts: unknown[] };
    }[];
    expect(listB.every((i) => i.review.conflicts.length === 0)).toBe(true);
  });

  it('never logs a category id, a sensitivity or a name', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await call('a', 'POST', '/api/me/supplements', { spec: spec('Ferro'), source: 'self' });
    await call('a', 'GET', '/api/me/supplements');
    const out = JSON.stringify([...spy.mock.calls, ...log.mock.calls, ...warn.mock.calls]);
    expect(out).not.toMatch(/iron|Ferro|conflicts/);
  });
});

describe('validation (AC1–AC4 at the boundary)', () => {
  it.each<[string, unknown, { code: string; path: string }]>([
    ['blank name', { spec: spec('   '), source: 'self' }, { code: 'blank', path: 'spec.name' }],
    [
      'long name',
      { spec: spec('x'.repeat(61)), source: 'self' },
      { code: 'tooLong', path: 'spec.name' },
    ],
    ['line break', { spec: spec('a\nb'), source: 'self' }, { code: 'badText', path: 'spec.name' }],
    [
      'dose off step',
      { spec: spec('A', { dose: { amount: 0.3, unit: 'capsule' } }), source: 'self' },
      { code: 'badStep', path: 'spec.dose.amount' },
    ],
    [
      'withMeal without slot',
      { spec: spec('A', { timing: { at: 'withMeal' } }), source: 'self' },
      { code: 'inconsistent', path: 'spec.timing.slot' },
    ],
    [
      'unknown source',
      { spec: spec('A'), source: 'doctor' },
      { code: 'unknownValue', path: 'source' },
    ],
    ['missing source', { spec: spec('A') }, { code: 'badShape', path: 'source' }],
    ['missing spec', { source: 'self' }, { code: 'badShape', path: 'spec' }],
    [
      'forged personId',
      { spec: spec('A'), source: 'self', personId: RANDOM_ID },
      { code: 'unknownKey', path: '' },
    ],
    ['array body', [], { code: 'badShape', path: '' }],
    ['null body', null, { code: 'badShape', path: '' }],
  ])('POST rejects %s with SUPPLEMENT_INVALID and writes nothing', async (_n, body, issue) => {
    const r = await call('a', 'POST', '/api/me/supplements', body);
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('SUPPLEMENT_INVALID');
    expect(r.json.issues).toContainEqual(expect.objectContaining(issue));
    expect(await allRows()).toBe('[]');
  });

  it('rejects malformed JSON', async () => {
    const res = await hh.h.app.request('https://prato.example/api/me/supplements', {
      method: 'POST',
      headers: {
        origin: 'https://prato.example',
        cookie: hh.cookies.a,
        'content-type': 'application/json',
      },
      body: '{"spec":',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: 'SUPPLEMENT_INVALID',
      issues: [{ code: 'badShape', path: '' }],
    });
  });

  it('a body over the limit is 413', async () => {
    const r = await call('a', 'POST', '/api/me/supplements', {
      spec: spec('A', { notes: 'x'.repeat(SUPPLEMENTS_BODY_LIMIT) }),
      source: 'self',
    });
    expect(r.status).toBe(413);
    expect(await allRows()).toBe('[]');
  });

  it('a duplicate active name (folded) is duplicateName; a stopped one is free', async () => {
    const id = await create('a', 'Vitamina D');
    const dup = await call('a', 'POST', '/api/me/supplements', {
      spec: spec('vitamina  d'),
      source: 'self',
    });
    expect(dup.status).toBe(400);
    expect(dup.json).toEqual({
      code: 'SUPPLEMENT_INVALID',
      issues: [{ code: 'duplicateName', path: 'spec.name' }],
    });
    await call('a', 'PUT', `/api/me/supplements/${id}`, {
      spec: spec('Vitamina D'),
      source: 'self',
      stoppedOn: '2026-12-01',
    });
    expect(
      (await call('a', 'POST', '/api/me/supplements', { spec: spec('vitamina d'), source: 'self' }))
        .status,
    ).toBe(201);
    // Resuming the stopped one now collides with the new active one.
    const resume = await call('a', 'PUT', `/api/me/supplements/${id}`, {
      spec: spec('Vitamina D'),
      source: 'self',
      stoppedOn: null,
    });
    expect(resume.status).toBe(400);
    expect(resume.json.issues).toEqual([{ code: 'duplicateName', path: 'spec.name' }]);
  });

  it('the same name for another person is fine', async () => {
    await create('a', 'Suplemento A');
    await create('b', 'Suplemento A');
  });

  it('caps active items at 30 (tooMany)', async () => {
    for (let i = 0; i < 30; i++) await create('a', `Suplemento ${String(i)}`);
    const r = await call('a', 'POST', '/api/me/supplements', {
      spec: spec('Mais um'),
      source: 'self',
    });
    expect(r.status).toBe(400);
    expect(r.json.issues).toEqual([{ code: 'tooMany', path: '', params: { max: 30 } }]);
  });

  it('PUT requires spec, source and stoppedOn and a real stoppedOn date not after today', async () => {
    const id = await create('a', 'Suplemento A');
    const before = await allRows();
    for (const [body, issue] of [
      [
        { spec: spec('A'), source: 'self' },
        { code: 'badShape', path: 'stoppedOn' },
      ],
      [
        { spec: spec('A'), source: 'self', stoppedOn: '2026-02-30' },
        { code: 'badDate', path: 'stoppedOn' },
      ],
      [
        { spec: spec('A'), source: 'self', stoppedOn: '0000-01-01' },
        { code: 'badDate', path: 'stoppedOn' },
      ],
      [
        { spec: spec('A'), source: 'self', stoppedOn: '2026-12-03' },
        { code: 'futureDate', path: 'stoppedOn' },
      ],
      [
        { spec: spec('A'), source: 'self', stoppedOn: '2099-01-01' },
        { code: 'futureDate', path: 'stoppedOn' },
      ],
      [
        { spec: spec('A'), source: 'self', stoppedOn: null, x: 1 },
        { code: 'unknownKey', path: '' },
      ],
    ] as const) {
      const r = await call('a', 'PUT', `/api/me/supplements/${id}`, body);
      expect(r.status).toBe(400);
      expect(r.json.issues).toContainEqual(issue);
    }
    expect(await allRows()).toBe(before);
  });

  it('PUT of an unknown id is 404 NOT_FOUND', async () => {
    const r = await call('a', 'PUT', `/api/me/supplements/${RANDOM_ID}`, {
      spec: spec('A'),
      source: 'self',
      stoppedOn: null,
    });
    expect(r.status).toBe(404);
    expect(r.json).toEqual({ code: 'NOT_FOUND' });
  });

  it('issues never echo the input text', async () => {
    const r = await call('a', 'POST', '/api/me/supplements', {
      spec: spec('§'.repeat(61), { notes: '§\n§', dose: { amount: -1, unit: '§' } }),
      source: '§',
      '§': 1,
    });
    expect(r.status).toBe(400);
    expect(r.text).not.toContain('§');
  });
});

describe('today and logs (AC7, AC8)', () => {
  it('GET /today lists due items with their status for today by default', async () => {
    const a = await create('a', 'Suplemento A');
    const b = await create('a', 'Suplemento B', 'self', { frequency: { kind: 'trainingDays' } });
    await create('a', 'Suplemento C', 'self', { frequency: { kind: 'weekdays', days: [1] } });
    await call('a', 'PUT', `/api/me/supplements/${a}/log/${TODAY}`, { status: 'taken' });
    const r = await call('a', 'GET', '/api/me/supplements/today');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({
      date: TODAY,
      dayType: null,
      entries: [
        {
          id: a,
          name: 'Suplemento A',
          dose: null,
          timing: { at: 'wakeUp' },
          source: 'self',
          group: 'due',
          status: 'taken',
        },
        {
          id: b,
          name: 'Suplemento B',
          dose: null,
          timing: { at: 'wakeUp' },
          source: 'self',
          group: 'conditional',
          status: null,
        },
      ],
    });
  });

  it('GET /today?date= reads within the window and rejects outside it', async () => {
    const a = await create('a', 'Suplemento A');
    await call('a', 'PUT', `/api/me/supplements/${a}/log/2026-11-25`, { status: 'skipped' });
    const r = await call('a', 'GET', '/api/me/supplements/today?date=2026-11-25');
    expect(r.json.date).toBe('2026-11-25');
    expect((r.json.entries as { status: string }[])[0]?.status).toBe('skipped');
    for (const [date, code] of [
      ['2026-11-24', 'tooOld'],
      ['2026-12-03', 'futureDate'],
      ['2026-13-01', 'badDate'],
      ['x', 'badDate'],
    ] as const) {
      const bad = await call('a', 'GET', `/api/me/supplements/today?date=${date}`);
      expect(bad.status).toBe(400);
      expect(bad.json).toEqual({ code: 'SUPPLEMENT_INVALID', issues: [{ code, path: 'date' }] });
    }
  });

  it('PUT log replaces the status, DELETE clears it; one row per day', async () => {
    const a = await create('a', 'Suplemento A');
    const path = `/api/me/supplements/${a}/log/${TODAY}`;
    const r1 = await call('a', 'PUT', path, { status: 'taken' });
    expect(r1.status).toBe(200);
    expect(r1.json).toEqual({ log: { supplementId: a, date: TODAY, status: 'taken' } });
    await call('a', 'PUT', path, { status: 'skipped' });
    const rows = await t.query<{ status: string; source: string }>(
      'select status, source from supplement_log',
    );
    expect(rows).toEqual([{ status: 'skipped', source: 'app' }]);
    const d = await call('a', 'DELETE', path);
    expect(d.status).toBe(204);
    expect(await t.query('select 1 from supplement_log')).toEqual([]);
    // Clearing an unlogged day is a no-op 204.
    expect((await call('a', 'DELETE', path)).status).toBe(204);
  });

  it.each([
    ['2026-11-24', 'tooOld'],
    ['2026-12-03', 'futureDate'],
    ['2026-02-30', 'badDate'],
  ])('PUT log on %s is %s', async (date, code) => {
    const a = await create('a', 'Suplemento A');
    const r = await call('a', 'PUT', `/api/me/supplements/${a}/log/${date}`, { status: 'taken' });
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ code: 'SUPPLEMENT_INVALID', issues: [{ code, path: 'date' }] });
  });

  it('logging on or after the stop date is stopped; before it is fine', async () => {
    const a = await create('a', 'Suplemento A');
    await call('a', 'PUT', `/api/me/supplements/${a}`, {
      spec: spec('Suplemento A'),
      source: 'self',
      stoppedOn: '2026-12-01',
    });
    const r = await call('a', 'PUT', `/api/me/supplements/${a}/log/2026-12-01`, {
      status: 'taken',
    });
    expect(r.json).toEqual({
      code: 'SUPPLEMENT_INVALID',
      issues: [{ code: 'stopped', path: 'date' }],
    });
    expect(
      (await call('a', 'PUT', `/api/me/supplements/${a}/log/2026-11-30`, { status: 'taken' }))
        .status,
    ).toBe(200);
  });

  it('a log on or after the stop date can still be cleared', async () => {
    const a = await create('a', 'Suplemento A');
    const path = `/api/me/supplements/${a}/log/${TODAY}`;
    expect((await call('a', 'PUT', path, { status: 'taken' })).status).toBe(200);
    const stop = await call('a', 'PUT', `/api/me/supplements/${a}`, {
      spec: spec('Suplemento A'),
      source: 'self',
      stoppedOn: TODAY,
    });
    expect(stop.status).toBe(200);
    // Changing the status stays rejected; clearing is allowed.
    expect((await call('a', 'PUT', path, { status: 'skipped' })).json).toEqual({
      code: 'SUPPLEMENT_INVALID',
      issues: [{ code: 'stopped', path: 'date' }],
    });
    expect((await call('a', 'DELETE', path)).status).toBe(204);
    expect(await t.query('select 1 from supplement_log')).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['null status', { status: null }],
    ['missed', { status: 'missed' }],
    ['extra key', { status: 'taken', personId: RANDOM_ID }],
    ['empty', {}],
  ])('PUT log rejects %s', async (_n, body) => {
    const a = await create('a', 'Suplemento A');
    const before = await allRows();
    const r = await call('a', 'PUT', `/api/me/supplements/${a}/log/${TODAY}`, body);
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('SUPPLEMENT_INVALID');
    expect(await allRows()).toBe(before);
  });

  it('log routes on an unknown id are 404', async () => {
    for (const method of ['PUT', 'DELETE'] as const) {
      const r = await call(
        'a',
        method,
        `/api/me/supplements/${RANDOM_ID}/log/${TODAY}`,
        method === 'PUT' ? { status: 'taken' } : undefined,
      );
      expect(r.status).toBe(404);
      expect(r.json).toEqual({ code: 'NOT_FOUND' });
    }
  });
});

describe('stored data is re-validated on read', () => {
  it('a corrupt stored spec is a 500 that logs codes only and is never overwritten', async () => {
    const id = await create('a', 'Suplemento Secreto');
    await t.query(
      `update supplement set spec = '{"name": "Suplemento Secreto", "dose": {"amount": -5, "unit": "mg"}}' where id = '${id}'`,
    );
    const before = await allRows();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await call('a', 'GET', '/api/me/supplements');
    expect(r.status).toBe(500);
    expect(r.text).not.toContain('Secreto');
    const logged = errors.mock.calls.flat().map(String).join('\n');
    expect(logged).toMatch(/outOfBounds/);
    expect(logged).not.toMatch(/Secreto|-5/);
    expect(
      (await call('a', 'POST', '/api/me/supplements', { spec: spec('Outro'), source: 'self' }))
        .status,
    ).toBe(500);
    expect(await allRows()).toBe(before);
  });
});

describe('privacy (H1 = A, B; H2 = C)', () => {
  /** A fills every table: items of each source, a stopped one, logs. */
  async function seedA(): Promise<string[]> {
    const ids = [
      await create('a', 'Suplemento A', 'dietitian', { dose: { amount: 1, unit: 'tablet' } }),
      await create('a', 'Suplemento B', 'otherProfessional'),
      await create('a', 'Suplemento C', 'self', { notes: 'nota de A' }),
    ];
    await call('a', 'PUT', `/api/me/supplements/${ids[0] ?? ''}/log/${TODAY}`, { status: 'taken' });
    await call('a', 'PUT', `/api/me/supplements/${ids[1] ?? ''}/log/2026-12-01`, {
      status: 'skipped',
    });
    return ids;
  }

  async function viewOf(who: Who): Promise<string[]> {
    const out: string[] = [];
    for (const path of [
      '/api/me/supplements',
      '/api/me/supplements/today',
      `/api/me/supplements/today?date=2026-12-01`,
      '/api/household',
      '/api/me',
    ]) {
      const r = await call(who, 'GET', path);
      out.push(`${String(r.status)} ${r.text}`);
    }
    return out;
  }

  it("A's data appears in no B or C response, with A's switches off (default) or on", async () => {
    const bBefore = await viewOf('b');
    const cBefore = await viewOf('c');
    await seedA();
    expect(await viewOf('b')).toEqual(bBefore);
    expect(await viewOf('c')).toEqual(cBefore);
    // Turning every switch on opens no supplements route for B: there is no peer view yet.
    await call('a', 'PATCH' as Method, '/api/me/sharing', { supplements: true });
    const bOn = (await viewOf('b')).join('\n');
    expect(bOn).not.toMatch(/Suplemento|nota de A/);
  });

  it("A's id used by B or C gives the same 404 as a random uuid on every route", async () => {
    const [id] = await seedA();
    const before = await allRows();
    for (const who of ['b', 'c'] as const) {
      for (const [method, suffix, body] of [
        ['PUT', '', { spec: spec('X'), source: 'self', stoppedOn: null }],
        ['PUT', `/log/${TODAY}`, { status: 'skipped' }],
        ['DELETE', `/log/${TODAY}`, undefined],
      ] as const) {
        const mine = await call(who, method, `/api/me/supplements/${id ?? ''}${suffix}`, body);
        const rnd = await call(who, method, `/api/me/supplements/${RANDOM_ID}${suffix}`, body);
        expect(mine.status).toBe(404);
        expect(mine.text).toBe(rnd.text);
      }
      const del = await call(who, 'DELETE', `/api/me/supplements/${id ?? ''}`);
      expect(del.status).toBe(204);
    }
    expect(await allRows()).toBe(before);
  });

  it('a forged personId in query or header is ignored', async () => {
    await seedA();
    const forged = { 'x-person-id': hh.ids.personA, 'x-prato-person': hh.ids.personA };
    const r = await call(
      'b',
      'GET',
      `/api/me/supplements?personId=${hh.ids.personA}`,
      undefined,
      forged,
    );
    expect(r.json).toEqual({ items: [] });
    const today = await call(
      'b',
      'GET',
      `/api/me/supplements/today?personId=${hh.ids.personA}`,
      undefined,
      forged,
    );
    expect(today.json.entries).toEqual([]);
    // B's write lands on B's own row.
    const w = await call(
      'b',
      'POST',
      `/api/me/supplements?personId=${hh.ids.personA}`,
      { spec: spec('Suplemento B1'), source: 'self' },
      forged,
    );
    expect(w.status).toBe(201);
    const owners = await t.query<{ person_id: string }>(
      `select person_id from supplement where name_key = 'suplemento b1'`,
    );
    expect(owners).toEqual([{ person_id: hh.ids.personB }]);
  });

  it('no log line ever carries a name, note or dose', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const ids = await seedA();
    await call('a', 'POST', '/api/me/supplements', { spec: spec('suplemento a'), source: 'self' });
    await call('a', 'GET', '/api/me/supplements/today');
    await call('a', 'DELETE', `/api/me/supplements/${ids[2] ?? ''}`);
    await t.query(
      `update supplement set spec = '{"name": "Suplemento A"}' where id = '${ids[0] ?? ''}'`,
    );
    await call('a', 'GET', '/api/me/supplements');
    const lines = [spy, info, log, warn].flatMap((s) => s.mock.calls.flat().map(String)).join('\n');
    expect(lines).not.toMatch(/Suplemento|suplemento|nota de A|tablet/);
  });

  it("deleting A's person cascades only A's rows", async () => {
    await seedA();
    await create('b', 'Suplemento B');
    const bView = await viewOf('b');
    await t.query(`delete from person where id = '${hh.ids.personA}'`);
    const owners = await t.query<{ p: string }>(
      `select distinct person_id as p from supplement union select distinct person_id from supplement_log`,
    );
    expect(owners).toEqual([{ p: hh.ids.personB }]);
    expect((await viewOf('b')).slice(0, 3)).toEqual(bView.slice(0, 3));
  });
});

describe('auth', () => {
  it('unauthenticated gets 401', async () => {
    expect((await api(hh.h.app, 'GET', '/api/me/supplements')).status).toBe(401);
    expect((await api(hh.h.app, 'GET', '/api/me/supplements/today')).status).toBe(401);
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
    const r = await api(d.app, 'GET', '/api/me/supplements', { cookie });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'no_household' });
  });

  it('a cross-origin write gets 403 and writes nothing', async () => {
    const r = await api(hh.h.app, 'POST', '/api/me/supplements', {
      cookie: hh.cookies.a,
      origin: 'https://evil.example',
      body: { spec: spec('A'), source: 'self' },
    });
    expect(r.status).toBe(403);
    expect(await allRows()).toBe('[]');
  });
});
