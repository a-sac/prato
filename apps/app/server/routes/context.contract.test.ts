/**
 * Contract tests for the household context routes (spec 029b AC6–AC10, P1–P5). Synthetic data
 * only: H1 = A (owner) + B (partner), H2 = C. Fixed clock (Wednesday 2026-12-02, Lisbon) and a
 * counting `newId`.
 */
import { MAX_ISSUES } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { CONTEXT_BODY_LIMIT } from './context.ts';

const NOW = new Date('2026-12-02T10:00:00Z');
const FIXED = {
  h1: '00000000-0000-4000-8000-0000000000a1',
  h2: '00000000-0000-4000-8000-0000000000a2',
  a: '00000000-0000-4000-8000-0000000000b1',
  b: '00000000-0000-4000-8000-0000000000b2',
  c: '00000000-0000-4000-8000-0000000000b3',
};

type Who = 'a' | 'b' | 'c';
interface Reply {
  status: number;
  text: string;
  headers: Headers;
  // Parsed JSON bodies are inspected loosely in tests.
  json: Record<string, unknown>;
}

function counter() {
  let n = 0;
  return () => `gen${String(++n)}`;
}

async function setup(fixedIds?: typeof FIXED) {
  const t = await createTestDb();
  const hh = await seedLinkedHouseholds(t.db, {
    app: { clock: () => NOW, newId: counter() },
    ...(fixedIds ? { fixedIds } : {}),
  });
  return { t, hh };
}

function client(hh: Household) {
  return async (
    who: Who,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    extra: { origin?: string | null; raw?: string } = {},
  ): Promise<Reply> => {
    const app = who === 'c' ? hh.hc.app : hh.h.app;
    const cookie = hh.cookies[who];
    const res =
      extra.raw === undefined
        ? await api(app, method, path, {
            cookie,
            ...(body === undefined ? {} : { body }),
            ...(extra.origin === undefined ? {} : { origin: extra.origin }),
          })
        : await app.request(`https://prato.example${path}`, {
            method,
            headers: {
              cookie,
              origin: 'https://prato.example',
              'content-type': 'application/json',
            },
            body: extra.raw,
          });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Non-JSON bodies are asserted through `text`.
    }
    return { status: res.status, text, headers: res.headers, json };
  };
}

let t: TestDb;
let hh: Household;
let call: ReturnType<typeof client>;

beforeEach(async () => {
  ({ t, hh } = await setup());
  call = client(hh);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

const HC = '/api/household/context';
const HC_OPS = '/api/household/context/ops';
const ME = '/api/me/context';
const ME_OPS = '/api/me/context/ops';

const oven = { op: 'setEquipment', item: 'oven', enabled: true };

async function contextRows(where = 'true') {
  return t.query<{ k: string; owner: string; doc: string; rev: number; at: string }>(
    `select 'h' as k, household_id::text as owner, doc::text as doc, rev, updated_at::text as at
       from household_context where ${where}
     union all
     select 'p', person_id::text, doc::text, rev, updated_at::text from person_context
     order by 1, 2`,
  );
}

function expectNoStore(r: Reply) {
  expect(r.headers.get('cache-control')).toBe('no-store');
}

describe('AC6 GET /api/household/context', () => {
  it('returns defaults, rev 0 and the current Lisbon week without writing', async () => {
    const r = await call('a', 'GET', HC);
    expect(r.status).toBe(200);
    expectNoStore(r);
    expect(Object.keys(r.json).sort()).toEqual(['context', 'rev', 'week']);
    expect(r.json.rev).toBe(0);
    const ctx = r.json.context as { pattern: Record<string, unknown> };
    expect(Object.keys(ctx.pattern).sort()).toEqual([hh.ids.personA, hh.ids.personB].sort());
    const week = r.json.week as { days: { date: string }[]; own: { viewerId: string } };
    expect(week.days.map((d) => d.date)).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(week.own.viewerId).toBe(hh.ids.personA);
    expect(await contextRows()).toEqual([]);
  });

  it('honours ?start and ignores query ids', async () => {
    const r = await call('a', 'GET', `${HC}?start=2026-12-09&householdId=${hh.ids.h2}`);
    expect(r.status).toBe(200);
    const week = r.json.week as { days: { date: string }[] };
    expect(week.days[0]?.date).toBe('2026-12-09');
    const ctx = r.json.context as { pattern: Record<string, unknown> };
    expect(Object.keys(ctx.pattern)).toContain(hh.ids.personA);
  });

  it.each(['2026-02-30', 'x', '2026-1-01', ''])('rejects start=%j with badDate', async (s) => {
    const r = await call('a', 'GET', `${HC}?start=${s}`);
    expect(r.status).toBe(400);
    expectNoStore(r);
    expect(r.json).toEqual({
      code: 'CONTEXT_INVALID',
      issues: [{ code: 'badDate', path: 'start' }],
    });
  });

  it('never exposes row ids or timestamps', async () => {
    await call('a', 'POST', HC_OPS, { ops: [oven] });
    await call('a', 'POST', ME_OPS, {
      ops: [
        { op: 'putPrivateMode', mode: { kind: 'freeMeal', date: '2026-12-03', meal: 'lunch' } },
      ],
    });
    const rowIds = await t.query<{ id: string }>(
      'select id::text as id from household_context union all select id::text from person_context',
    );
    expect(rowIds).toHaveLength(2);
    for (const r of [await call('a', 'GET', HC), await call('a', 'GET', ME)]) {
      for (const { id } of rowIds) expect(r.text).not.toContain(id);
      expect(r.text).not.toMatch(/created|updated/i);
    }
  });

  it('shows the synthetic household week with the expected diners and sources', async () => {
    const { personA: A, personB: B } = hh.ids;
    const lunch = (weekday: number, value: string) => ({
      op: 'setPattern',
      memberId: A,
      weekday,
      meal: 'lunch',
      value,
    });
    const dinnerOut = (memberId: string, from: string) => ({
      op: 'setAttendance',
      memberId,
      from,
      meals: ['dinner'],
      value: 'out',
    });
    const ops = [
      lunch(0, 'lunchbox'),
      lunch(1, 'lunchbox'),
      lunch(2, 'lunchbox'),
      lunch(3, 'out'),
      {
        op: 'putEvent',
        event: {
          label: 'Almoço de família',
          anchor: '2026-12-05',
          every: 1,
          meal: 'lunch',
          members: [A, B],
          effect: 'out',
        },
      },
      dinnerOut(A, '2026-12-01'),
      dinnerOut(B, '2026-12-01'),
      dinnerOut(A, '2026-12-04'),
      dinnerOut(B, '2026-12-04'),
      { op: 'putMode', mode: { kind: 'holiday', from: '2026-12-02', to: '2026-12-02' } },
    ];
    const w = await call('b', 'POST', HC_OPS, { ops });
    expect(w.status).toBe(200);
    expect(w.json.rev).toBe(1);
    const r = await call('a', 'GET', HC);
    interface Meal {
      diners: string[];
      lunchboxes: string[];
      out: string[];
      attendance: Record<string, { source: string; eventId?: string }>;
    }
    const days = (r.json.week as { days: { holiday: boolean; meals: Record<string, Meal> }[] })
      .days;
    const m = (d: number, meal: 'lunch' | 'dinner') => {
      const x = days[d]?.meals[meal];
      if (!x) throw new Error('missing meal');
      return x;
    };
    const who = (x: Meal) => ({ diners: x.diners, lunchboxes: x.lunchboxes, out: x.out });
    // Office days: a lunch box Mon/Tue, lunch out on Thursday.
    expect(who(m(0, 'lunch'))).toEqual({ diners: [B], lunchboxes: [A], out: [] });
    expect(m(0, 'lunch').attendance[A]?.source).toBe('pattern');
    expect(who(m(1, 'lunch'))).toEqual({ diners: [B], lunchboxes: [A], out: [] });
    expect(who(m(3, 'lunch'))).toEqual({ diners: [B], lunchboxes: [], out: [A] });
    // One-off dinners out for both (Tue, Fri).
    for (const d of [1, 4]) {
      expect(who(m(d, 'dinner'))).toEqual({ diners: [], lunchboxes: [], out: [A, B] });
      expect(m(d, 'dinner').attendance[B]?.source).toBe('override');
    }
    // Holiday on Wednesday: the lunch box becomes a meal at home.
    expect(days[2]?.holiday).toBe(true);
    expect(who(m(2, 'lunch'))).toEqual({ diners: [A, B], lunchboxes: [], out: [] });
    expect(m(2, 'lunch').attendance[A]?.source).toBe('holiday');
    // The weekly family lunch out on Saturday.
    expect(who(m(5, 'lunch'))).toEqual({ diners: [], lunchboxes: [], out: [A, B] });
    expect(m(5, 'lunch').attendance[A]).toEqual({
      value: 'out',
      source: 'event',
      eventId: 'gen1',
    });
    expect(who(m(6, 'dinner'))).toEqual({ diners: [A, B], lunchboxes: [], out: [] });
  });
});

describe('AC7 POST /api/household/context/ops', () => {
  it('inserts with rev 1, then bumps rev, and the partner sees it (P1)', async () => {
    const one = await call('a', 'POST', HC_OPS, { ops: [oven] });
    expect(one.status).toBe(200);
    expectNoStore(one);
    expect(Object.keys(one.json).sort()).toEqual(['context', 'rev']);
    expect(one.json.rev).toBe(1);
    const two = await call('b', 'POST', HC_OPS, {
      ops: [{ op: 'setBusy', memberId: hh.ids.personB, date: '2026-12-03', minutes: 15 }],
    });
    expect(two.json.rev).toBe(2);
    const ra = await call('a', 'GET', HC);
    const rb = await call('b', 'GET', HC);
    expect(ra.json.context).toEqual(rb.json.context);
    expect(ra.json.rev).toBe(2);
    expect(rb.json.rev).toBe(2);
    expect((rb.json.context as { equipment: string[] }).equipment).toEqual(['oven']);
    expect((ra.json.context as { busy: unknown[] }).busy).toHaveLength(1);
  });

  it('gives 409 CONTEXT_CONFLICT when every compare-and-swap loses, writing nothing', async () => {
    await call('a', 'POST', HC_OPS, { ops: [oven] });
    // Every UPDATE on the table now affects zero rows, as if a rival always won the race.
    await t.query(
      'create function lose_race() returns trigger language plpgsql as $$ begin return null; end $$',
    );
    await t.query(
      'create trigger lose_race before update on household_context for each row execute function lose_race()',
    );
    const before = await contextRows();
    const r = await call('a', 'POST', HC_OPS, {
      ops: [{ op: 'setEquipment', item: 'grill', enabled: true }],
    });
    expect(r.status).toBe(409);
    expectNoStore(r);
    expect(r.json).toEqual({ code: 'CONTEXT_CONFLICT' });
    expect(await contextRows()).toEqual(before);
  });
});

describe('AC8 /api/me/context', () => {
  it.each(['a', 'b'] as const)('works the same for %s (owner or partner)', async (who) => {
    const empty = await call(who, 'GET', ME);
    expect(empty.status).toBe(200);
    expectNoStore(empty);
    expect(empty.json).toEqual({ context: { v: 1, modes: [] }, rev: 0 });
    const w = await call(who, 'POST', ME_OPS, {
      ops: [{ op: 'putPrivateMode', mode: { kind: 'sick', from: '2026-12-02', to: '2026-12-03' } }],
    });
    expect(w.status).toBe(200);
    expect(w.json).toEqual({
      context: {
        v: 1,
        modes: [{ id: 'gen1', kind: 'sick', from: '2026-12-02', to: '2026-12-03' }],
      },
      rev: 1,
    });
    expect((await call(who, 'GET', ME)).json).toEqual(w.json);
    const week = (await call(who, 'GET', HC)).json.week as { own: { sick: string[] } };
    expect(week.own.sick).toEqual(['2026-12-02', '2026-12-03']);
  });
});

describe('AC9 errors', () => {
  it.each([
    ['not JSON', '{"ops":'],
    ['an array', '[]'],
    ['a string', '"ops"'],
    ['null', 'null'],
    ['empty', ''],
    ['no ops', '{}'],
    ['ops not an array', '{"ops":{"0":{}}}'],
  ])('%s gives badShape at ops', async (_label, raw) => {
    for (const path of [HC_OPS, ME_OPS]) {
      const r = await call('a', 'POST', path, undefined, { raw });
      expect(r.status).toBe(400);
      expectNoStore(r);
      expect(r.json).toEqual({
        code: 'CONTEXT_INVALID',
        issues: [{ code: 'badShape', path: 'ops' }],
      });
    }
    expect(await contextRows()).toEqual([]);
  });

  it('domain failures give codes, paths and numeric params only', async () => {
    const r = await call('a', 'POST', HC_OPS, {
      ops: [
        { op: 'setBusy', memberId: hh.ids.personA, date: '2026-12-03', minutes: 999 },
        { op: 'setEquipment', item: 'toaster', enabled: true },
      ],
    });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('CONTEXT_INVALID');
    const issues = r.json.issues as { code: string; path: string; params?: object }[];
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.length).toBeLessThanOrEqual(100);
    for (const i of issues) {
      expect(Object.keys(i).every((k) => ['code', 'path', 'params'].includes(k))).toBe(true);
      for (const v of Object.values(i.params ?? {})) expect(typeof v).toBe('number');
    }
    expect(await contextRows()).toEqual([]);
  });

  it('caps the reported issues', async () => {
    const many = Array.from({ length: 51 }, () => oven);
    const r = await call('a', 'POST', HC_OPS, { ops: many });
    expect(r.status).toBe(400);
    expect(r.json.issues).toEqual([{ code: 'tooMany', path: 'ops', params: { max: 50 } }]);
  });

  it('per-op issues stay within MAX_ISSUES for bodies under the limit', async () => {
    const meals = { op: 'setAttendance', memberId: 'x', from: '2028-03-01', value: 'out' };
    const event = { label: 'x', anchor: '2028-03-01', every: 1, meal: 'lunch', effect: 'out' };
    const extra = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`k${String(i)}`, 1]));
    const bodies: [string, unknown][] = [
      [HC_OPS, { ops: [{ ...meals, meals: Array(30_000).fill(0) }] }],
      [HC_OPS, { ops: [{ op: 'removeMode', id: 'x', ...extra }] }],
      [ME_OPS, { ops: [{ op: 'removePrivateMode', id: 'x', ...extra }] }],
      [HC_OPS, { ops: [{ op: 'putEvent', event: { ...event, members: Array(30_000).fill(0) } }] }],
      [HC_OPS, { ops: Array(50).fill({ op: 'setBusy', memberId: 'x', date: 'x', minutes: 'x' }) }],
    ];
    for (const [path, body] of bodies) {
      expect(JSON.stringify(body).length).toBeLessThan(CONTEXT_BODY_LIMIT);
      const r = await call('a', 'POST', path, body);
      expect(r.status).toBe(400);
      expect(r.json.code).toBe('CONTEXT_INVALID');
      const issues = r.json.issues as unknown[];
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.length).toBeLessThanOrEqual(MAX_ISSUES);
    }
    expect(await contextRows()).toEqual([]);
  });

  it('a body over 64 KiB gives 413 before parsing', async () => {
    const pad = 'x'.repeat(CONTEXT_BODY_LIMIT);
    for (const path of [HC_OPS, ME_OPS]) {
      const r = await call('a', 'POST', path, { ops: [oven], pad });
      expect(r.status).toBe(413);
      expectNoStore(r);
      expect(r.json).toEqual({ code: 'PAYLOAD_TOO_LARGE' });
      // Not JSON at all, still 413: the size check runs first.
      const raw = await call('a', 'POST', path, undefined, { raw: `{${pad}` });
      expect(raw.status).toBe(413);
    }
    expect(await contextRows()).toEqual([]);
  });

  it('a stored doc that fails to load gives 500, logs codes only and is never overwritten', async () => {
    const marker = 'zqSTOREDzq';
    await t.query(
      `insert into household_context (household_id, doc, rev)
       values ('${hh.ids.h1}', '{"v": 1, "note": "${marker}"}', 7)`,
    );
    await t.query(
      `insert into person_context (person_id, doc, rev)
       values ('${hh.ids.personA}', '{"v": 1, "modes": [{"id": "${marker}"}]}', 3)`,
    );
    const before = await contextRows();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const replies = [
      await call('a', 'GET', HC),
      await call('a', 'POST', HC_OPS, { ops: [oven] }),
      await call('a', 'GET', ME),
      await call('a', 'POST', ME_OPS, { ops: [] }),
      await call('b', 'GET', HC),
    ];
    for (const r of replies) {
      expect(r.status).toBe(500);
      expectNoStore(r);
      expect(r.json).toEqual({ error: 'internal' });
    }
    const lines = log.mock.calls.map((c) => c.map(String).join(' '));
    expect(lines).toHaveLength(replies.length);
    for (const l of lines) {
      expect(l).toMatch(/^context_doc_invalid(:[a-zA-Z]+)+$/);
      expect(l).not.toContain(marker);
    }
    expect(await contextRows()).toEqual(before);
  });

  it('ignores personId and householdId in the body', async () => {
    const r = await call('a', 'POST', HC_OPS, {
      ops: [oven],
      personId: hh.ids.personC,
      householdId: hh.ids.h2,
    });
    expect(r.status).toBe(200);
    expect(await contextRows()).toEqual([
      expect.objectContaining({ k: 'h', owner: hh.ids.h1, rev: 1 }),
    ]);
  });
});

describe('AC10 transport', () => {
  it('all four routes need a session', async () => {
    for (const [method, path] of [
      ['GET', HC],
      ['POST', HC_OPS],
      ['GET', ME],
      ['POST', ME_OPS],
    ] as const) {
      const r = await api(hh.h.app, method, path, method === 'POST' ? { body: { ops: [] } } : {});
      expect(r.status).toBe(401);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('POSTs need the trusted origin', async () => {
    for (const path of [HC_OPS, ME_OPS]) {
      const r = await call('a', 'POST', path, { ops: [oven] }, { origin: 'https://evil.example' });
      expect(r.status).toBe(403);
    }
    expect(await contextRows()).toEqual([]);
  });

  it('a user without a household gets 403 no_household', async () => {
    await t.query(`update person set user_id = null where id = '${hh.ids.personC}'`);
    for (const [method, path] of [
      ['GET', HC],
      ['POST', HC_OPS],
      ['GET', ME],
      ['POST', ME_OPS],
    ] as const) {
      const r = await call('c', method, path, method === 'POST' ? { ops: [] } : undefined);
      expect(r.status).toBe(403);
      expectNoStore(r);
      expect(r.json).toEqual({ error: 'no_household' });
    }
  });
});

describe('privacy', () => {
  it('P1 C reads H2 defaults with only its own id and its writes leave H1 untouched', async () => {
    await call('a', 'POST', HC_OPS, { ops: [oven] });
    await call('a', 'POST', ME_OPS, {
      ops: [{ op: 'putPrivateMode', mode: { kind: 'sick', from: '2026-12-02', to: '2026-12-02' } }],
    });
    const h1 = `household_id = '${hh.ids.h1}'`;
    const before = (await contextRows(h1)).filter((r) => r.k === 'h' || r.owner !== hh.ids.personC);
    const r = await call('c', 'GET', HC);
    expect(r.status).toBe(200);
    expect(r.json.rev).toBe(0);
    expect(Object.keys((r.json.context as { pattern: object }).pattern)).toEqual([hh.ids.personC]);
    expect(r.text).not.toContain(hh.ids.personA);
    expect(r.text).not.toContain(hh.ids.personB);
    expect((await call('c', 'GET', ME)).json).toEqual({ context: { v: 1, modes: [] }, rev: 0 });
    expect((await call('c', 'POST', HC_OPS, { ops: [oven] })).status).toBe(200);
    expect((await call('c', 'POST', ME_OPS, { ops: [] })).status).toBe(200);
    const after = (await contextRows(h1)).filter((r) => r.k === 'h' || r.owner !== hh.ids.personC);
    expect(after).toEqual(before);
  });

  it("P2 twin run: A's private writes change nothing B receives", async () => {
    const privateOps = {
      ops: [
        {
          op: 'putPrivateMode',
          mode: { id: 'pA-sick', kind: 'sick', from: '2026-12-01', to: '2026-12-03' },
        },
        {
          op: 'putPrivateMode',
          mode: { id: 'pA-free', kind: 'freeMeal', date: '2026-12-04', meal: 'dinner' },
        },
      ],
    };
    async function run(withA: boolean) {
      const s = await setup(FIXED);
      try {
        const go = client(s.hh);
        const rows = () =>
          s.t.query<{ doc: string; rev: number }>(
            'select doc::text as doc, rev from household_context',
          );
        let householdAfterA: unknown = null;
        if (withA) {
          const before = await rows();
          expect((await go('a', 'POST', ME_OPS, privateOps)).status).toBe(200);
          householdAfterA = { before, after: await rows() };
        }
        const seq = [
          await go('b', 'GET', HC),
          await go('b', 'GET', `${HC}?start=2026-12-01`),
          await go('b', 'POST', HC_OPS, {
            ops: [
              { op: 'putMode', mode: { kind: 'away', from: '2026-12-05', to: '2026-12-06' } },
              {
                op: 'setAttendance',
                memberId: FIXED.a,
                from: '2026-12-02',
                to: '2026-12-03',
                meals: ['lunch', 'dinner'],
                value: 'out',
              },
            ],
          }),
          await go('b', 'GET', HC),
          await go('b', 'GET', ME),
          await go('b', 'POST', HC_OPS, { ops: [{ op: 'removeMode', id: 'gen1' }] }),
          await go('b', 'POST', HC_OPS, { ops: [{ op: 'nope' }] }),
          await go('b', 'GET', `${HC}?start=2026-12-02`),
        ];
        return {
          replies: seq.map((r) => [r.status, r.text]),
          household: await rows(),
          householdAfterA,
        };
      } finally {
        await s.t.close();
      }
    }
    const one = await run(false);
    const two = await run(true);
    expect(two.replies).toEqual(one.replies);
    expect(two.household).toEqual(one.household);
    expect(two.householdAfterA).toEqual({ before: [], after: [] });
    expect(one.replies.every(([status]) => status === 200 || status === 400)).toBe(true);
  });

  it('P3 ops are not accepted on the other route, and personId cannot redirect a write', async () => {
    const personOp = {
      op: 'putPrivateMode',
      mode: { kind: 'freeMeal', date: '2026-12-03', meal: 'lunch' },
    };
    const onHousehold = await call('a', 'POST', HC_OPS, { ops: [oven, personOp] });
    expect(onHousehold.status).toBe(400);
    expect(onHousehold.json.issues).toEqual([{ code: 'badShape', path: 'ops[1].op' }]);
    const onMe = await call('a', 'POST', ME_OPS, { ops: [personOp, oven] });
    expect(onMe.status).toBe(400);
    expect(onMe.json.issues).toEqual([{ code: 'badShape', path: 'ops[1].op' }]);
    expect(await contextRows()).toEqual([]);

    const r = await call('a', 'POST', ME_OPS, { ops: [personOp], personId: hh.ids.personB });
    expect(r.status).toBe(200);
    const rows = await contextRows();
    expect(rows.map((x) => [x.k, x.owner])).toEqual([['p', hh.ids.personA]]);
    expect((await call('b', 'GET', ME)).json).toEqual({ context: { v: 1, modes: [] }, rev: 0 });
  });

  it("P4 C's id in a household op is indistinguishable from a random uuid", async () => {
    const busy = (memberId: string) => ({
      ops: [{ op: 'setBusy', memberId, date: '2026-12-03', minutes: 20 }],
    });
    const asC = await call('a', 'POST', HC_OPS, busy(hh.ids.personC));
    const random = await call('a', 'POST', HC_OPS, busy(crypto.randomUUID()));
    expect(asC.status).toBe(400);
    expect(asC.json).toEqual(random.json);
    expect(asC.json.issues).toEqual([{ code: 'unknownMember', path: 'ops[0].memberId' }]);
  });

  it("P5 A's private ids and dates reach no B or C response, error body or log line", async () => {
    const marks = ['zqSickIdA', 'zqFreeIdA', '2027-02-15', '2027-02-16', '2027-02-17'];
    const spies = (['error', 'log', 'warn', 'info', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const own = await call('a', 'POST', ME_OPS, {
      ops: [
        {
          op: 'putPrivateMode',
          mode: { id: marks[0], kind: 'sick', from: marks[2], to: marks[3] },
        },
        {
          op: 'putPrivateMode',
          mode: { id: marks[1], kind: 'freeMeal', date: marks[4], meal: 'lunch' },
        },
      ],
    });
    expect(own.status).toBe(200);
    // A's own error bodies echo neither: a duplicate freeMeal on the same slot.
    const dup = await call('a', 'POST', ME_OPS, {
      ops: [{ op: 'putPrivateMode', mode: { kind: 'freeMeal', date: marks[4], meal: 'lunch' } }],
    });
    expect(dup.status).toBe(400);
    const replies = [
      dup,
      await call('b', 'GET', HC),
      await call('b', 'GET', ME),
      await call('b', 'POST', HC_OPS, { ops: [oven] }),
      await call('b', 'POST', HC_OPS, { ops: [{ op: 'removeMode', id: marks[0] }] }),
      await call('b', 'POST', ME_OPS, { ops: [{ op: 'removePrivateMode', id: marks[0] }] }),
      await call('b', 'POST', HC_OPS, { ops: [{ op: 'nope' }] }),
      await call('c', 'GET', HC),
      await call('c', 'GET', ME),
      await call('c', 'POST', ME_OPS, { ops: [{ op: 'removePrivateMode', id: marks[1] }] }),
      await call('c', 'POST', HC_OPS, { ops: 'x' }),
    ];
    const logged = spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' ')));
    for (const text of [...replies.map((r) => r.text), ...logged]) {
      for (const m of marks) expect(text).not.toContain(m);
    }
    // A's modes are still there, untouched by B's and C's removals.
    const mine = (await call('a', 'GET', ME)).json.context as { modes: { id: string }[] };
    expect(mine.modes.map((m) => m.id).sort()).toEqual([marks[0], marks[1]].sort());
  });

  it('is not subject to visibleFacets: the private diet item never enters the household doc', async () => {
    await call('a', 'POST', ME_OPS, {
      ops: [
        { op: 'putPrivateMode', mode: { kind: 'freeMeal', date: '2026-12-03', meal: 'lunch' } },
      ],
    });
    await call('a', 'POST', HC_OPS, { ops: [oven] });
    const [row] = await t.query<{ doc: string }>('select doc::text as doc from household_context');
    expect(row?.doc).not.toMatch(/freeMeal|sick/);
  });
});
