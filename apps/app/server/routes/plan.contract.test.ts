/**
 * Contract tests for `/api/me/plan*` (spec 023 AC7–AC11 and Privacy). PGlite through
 * `app.request()`; synthetic plans only. H1 = A (owner) + B (partner), H2 = C. Fixed clock:
 * 2026-01-20 in Lisbon; each request moves it one second.
 */
import type { PlanRulesContent } from '@prato/domain';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SYNTHETIC_PLAN,
  toDraftInput,
} from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { createTestAuthApp, sessionCookie } from '../auth/test/harness.ts';
import { scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { api, type Household, seedLinkedHouseholds } from '../http/test/api.ts';
import { saveDraftFor } from '../plan-rules/store.ts';
import { PLAN_BODY_LIMIT } from './plan.ts';

const TODAY = '2026-01-20';
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 0, 20, 10, 0, 0, 0) + 1000 * tick++);
const RANDOM = { version: 7, rev: '2026-01-01T00:00:00.000Z' };
const OTHER: PlanRulesContent = { ...SYNTHETIC_PLAN, notes: 'Outra nota' };
const NOT_FOUND = '{"code":"PLAN_DRAFT_NOT_FOUND"}';
const CHANGED = '{"code":"PLAN_DRAFT_CHANGED"}';

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db, { app: { clock } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

type Who = 'a' | 'b' | 'c';
interface Reply {
  status: number;
  text: string;
  headers: Headers;
  json: Record<string, unknown>;
}

async function call(who: Who, method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await api(who === 'c' ? hh.hc.app : hh.h.app, method, `/api/me/plan${path}`, {
    cookie: hh.cookies[who],
    ...(body === undefined ? {} : { body }),
  });
  const text = await res.text();
  return {
    status: res.status,
    text,
    headers: res.headers,
    json: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
  };
}

const personOf = (who: Who) => ({ a: hh.ids.personA, b: hh.ids.personB, c: hh.ids.personC })[who];
const sdbOf = async (who: Who) => scopedDb(t.db, await scopeForPerson(t.db, personOf(who)));

interface V {
  version: number;
  rev: string;
  content: PlanRulesContent;
  effectiveFrom: string | null;
}
const get = async (who: Who) => {
  const r = await call(who, 'GET', '');
  return r.json as { today: string; active: V | null; draft: V | null };
};
const refOf = (v: V | null) => (v ? { version: v.version, rev: v.rev } : null);
const general = (notes: string) => ({ kind: 'general', tolerancePct: 0.1, notes });

/** Every plan and profile row of `who`, as text, for byte-level "wrote nothing" checks. */
const rowsOf = (who: Who) =>
  t.query<Record<string, string>>(
    `select 'v' as t, id::text, version::text, status, based_on::text, source,
            effective_from::text, activated_at::text, content::text, created_at::text,
            updated_at::text
       from plan_rules_version where person_id = '${personOf(who)}'
     union all
     select 'p', id::text, null, null, null, null, null, null, null, created_at::text,
            updated_at::text
       from nutrition_profile where person_id = '${personOf(who)}'
     order by 1, 2, 3`,
  );

/** A has a superseded, an active (from 2026-01-10) and a draft; C has an active and a draft. */
async function seedPlans() {
  const a = await sdbOf('a');
  await seedActivePlan(a, OTHER, '2026-01-05');
  await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-10');
  await saveDraftFor(a, clock, { content: OTHER, source: 'pdf' });
  const c = await sdbOf('c');
  await seedActivePlan(c, SYNTHETIC_PLAN, '2026-01-05');
  await saveDraftFor(c, clock, { content: OTHER, source: 'claude' });
}

describe('AC7 GET /api/me/plan', () => {
  it('is empty without a plan, no-store, with the household date', async () => {
    const r = await call('a', 'GET', '');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json).toEqual({ today: TODAY, active: null, draft: null });
  });

  it('returns the active version and the draft only, with rev and no ids', async () => {
    await seedPlans();
    const r = await call('a', 'GET', '');
    const { active, draft } = r.json as { active: Record<string, unknown>; draft: V };
    const keys = [
      'activatedAt',
      'basedOn',
      'content',
      'effectiveFrom',
      'rev',
      'source',
      'updatedAt',
      'version',
    ];
    expect(Object.keys(active).sort()).toEqual(keys);
    expect(Object.keys(draft).sort()).toEqual(keys);
    expect(active).toMatchObject({
      version: 2,
      basedOn: 1,
      effectiveFrom: '2026-01-10',
      content: SYNTHETIC_PLAN,
    });
    expect(active.rev).toBe(active.updatedAt);
    expect(active.rev).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(draft).toMatchObject({ version: 3, basedOn: 2, source: 'pdf', content: OTHER });
    expect(r.text).not.toContain(hh.ids.personA);
    const ids = await t.query<{ id: string }>(`select id::text from plan_rules_version`);
    for (const { id } of ids) expect(r.text).not.toContain(id);
  });
});

describe('AC8 POST /draft/edits', () => {
  it('the first edit of an empty plan creates a manual draft', async () => {
    const r = await call('a', 'POST', '/draft/edits', { expect: null, edit: general('Nota') });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect((r.json.draft as V & { source: string }).source).toBe('manual');
    expect((r.json.draft as V).content.notes).toBe('Nota');
    expect((await get('a')).draft).toEqual(r.json.draft);
  });

  it('edits the open draft with its rev, then the old rev is stale', async () => {
    await seedPlans();
    const { draft } = await get('a');
    const ok = await call('a', 'POST', '/draft/edits', {
      expect: refOf(draft),
      edit: { kind: 'daily', daily: toDraftInput(SYNTHETIC_PLAN).daily },
    });
    expect(ok.status).toBe(200);
    const next = ok.json.draft as V & { source: string };
    expect(next).toMatchObject({ version: 3, source: 'pdf' });
    expect(next.rev).not.toBe(draft?.rev);
    const stale = await call('a', 'POST', '/draft/edits', {
      expect: refOf(draft),
      edit: general('x'),
    });
    expect([stale.status, stale.text]).toEqual([409, CHANGED]);
  });

  it('maps badIndex, invalid and malformed bodies; none writes', async () => {
    await seedPlans();
    const { draft } = await get('a');
    const before = await rowsOf('a');
    const expect_ = refOf(draft);
    const bad = await call('a', 'POST', '/draft/edits', {
      expect: expect_,
      edit: { kind: 'slot', index: 40, item: null },
    });
    expect([bad.status, bad.json]).toEqual([400, { code: 'PLAN_BAD_INDEX' }]);
    const invalid = await call('a', 'POST', '/draft/edits', {
      expect: expect_,
      edit: { kind: 'general', tolerancePct: 0.9, notes: null },
    });
    expect([invalid.status, invalid.json]).toEqual([
      400,
      {
        code: 'PLAN_INVALID',
        issues: [{ code: 'outOfBounds', path: 'tolerance.pct', params: { min: 0, max: 0.25 } }],
      },
    ]);
    const shape = await call('a', 'POST', '/draft/edits', { expect: expect_ });
    expect([shape.status, shape.json]).toEqual([
      400,
      { code: 'INVALID_BODY', issues: [{ code: 'badShape', path: 'edit' }] },
    ]);
    const res = await api(hh.h.app, 'POST', '/api/me/plan/draft/edits', {
      cookie: hh.cookies.a,
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(400);
    expect(await rowsOf('a')).toEqual(before);
  });

  it('a body over 64 KB is 413 and writes nothing', async () => {
    const before = await rowsOf('a');
    const r = await call('a', 'POST', '/draft/edits', {
      expect: null,
      edit: general('x'.repeat(PLAN_BODY_LIMIT)),
    });
    expect(r.status).toBe(413);
    expect(await rowsOf('a')).toEqual(before);
  });
});

describe('AC9 POST /draft/activate', () => {
  it('activates from today by default and supersedes the active plan byte-identically', async () => {
    await seedPlans();
    const content = async () =>
      (
        await t.query<{ v: string; c: string }>(
          `select version::text as v, content::text as c from plan_rules_version
            where person_id = '${hh.ids.personA}' and version < 3 order by version`,
        )
      ).map((r) => r.c);
    const before = await content();
    const { draft } = await get('a');
    const r = await call('a', 'POST', '/draft/activate', refOf(draft));
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.json.active).toMatchObject({ version: 3, effectiveFrom: TODAY, content: OTHER });
    expect(await content()).toEqual(before);
    const after = await get('a');
    expect(after.draft).toBeNull();
    expect(after.active).toEqual(r.json.active);
  });

  it('maps every failure to its code, and none writes', async () => {
    await seedPlans();
    const { draft } = await get('a');
    const ref = refOf(draft) ?? RANDOM;
    const before = await rowsOf('a');
    const cases: [unknown, number, unknown][] = [
      [RANDOM, 404, { code: 'PLAN_DRAFT_NOT_FOUND' }],
      [{ ...ref, version: 2 }, 404, { code: 'PLAN_DRAFT_NOT_FOUND' }],
      [{ ...ref, rev: RANDOM.rev }, 409, { code: 'PLAN_DRAFT_CHANGED' }],
      [{ ...ref, effectiveFrom: '2026-01-21' }, 400, { code: 'PLAN_DATE_INVALID' }],
      [{ ...ref, effectiveFrom: '20/01/2026' }, 400, { code: 'PLAN_DATE_INVALID' }],
      [
        { ...ref, effectiveFrom: '2026-01-09' },
        400,
        { code: 'PLAN_DATE_BEFORE_ACTIVE', activeFrom: '2026-01-10' },
      ],
      [
        { ...ref, personId: hh.ids.personA },
        400,
        expect.objectContaining({ code: 'INVALID_BODY' }),
      ],
      [{ version: ref.version }, 400, expect.objectContaining({ code: 'INVALID_BODY' })],
    ];
    for (const [body, status, json] of cases) {
      const r = await call('a', 'POST', '/draft/activate', body);
      expect([r.status, r.json], JSON.stringify(body)).toEqual([status, json]);
    }
    expect(await rowsOf('a')).toEqual(before);
  });

  it('PLAN_INVALID when the stored draft no longer validates', async () => {
    await saveDraftFor(await sdbOf('a'), clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    await t.query(
      `update plan_rules_version set content = jsonb_set(content, '{tolerance,pct}', '0.9')`,
    );
    const { draft } = await get('a');
    const r = await call('a', 'POST', '/draft/activate', refOf(draft));
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('PLAN_INVALID');
  });
});

describe('AC10 POST /draft/discard', () => {
  it('deletes only the open draft; 404 and 409 as for activate', async () => {
    await seedPlans();
    const { draft } = await get('a');
    const ref = refOf(draft) ?? RANDOM;
    const kept = (await rowsOf('a')).filter((r) => r.status !== 'draft');
    const notFound = await call('a', 'POST', '/draft/discard', { ...ref, version: 2 });
    expect([notFound.status, notFound.text]).toEqual([404, NOT_FOUND]);
    const changed = await call('a', 'POST', '/draft/discard', { ...ref, rev: RANDOM.rev });
    expect([changed.status, changed.text]).toEqual([409, CHANGED]);
    const ok = await call('a', 'POST', '/draft/discard', ref);
    expect([ok.status, ok.text]).toEqual([204, '']);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await rowsOf('a')).toEqual(kept);
    const again = await call('a', 'POST', '/draft/discard', ref);
    expect([again.status, again.text]).toEqual([404, NOT_FOUND]);
  });
});

describe('CAS races', () => {
  it('edit vs edit: two edits with the same expect, exactly one wins', async () => {
    await seedPlans();
    const { draft } = await get('a');
    const rs = await Promise.all(
      ['x', 'y'].map((n) =>
        call('a', 'POST', '/draft/edits', { expect: refOf(draft), edit: general(n) }),
      ),
    );
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('edit vs MCP save_draft: the edit made against the old draft is 409', async () => {
    await seedPlans();
    const { draft } = await get('a');
    await saveDraftFor(await sdbOf('a'), clock, { content: SYNTHETIC_PLAN, source: 'claude' });
    const before = await rowsOf('a');
    const r = await call('a', 'POST', '/draft/edits', {
      expect: refOf(draft),
      edit: general('x'),
    });
    expect([r.status, r.text]).toEqual([409, CHANGED]);
    expect(await rowsOf('a')).toEqual(before);
  });

  it('activate vs re-import: the reviewed rev is gone, nothing is activated', async () => {
    await seedPlans();
    const { draft } = await get('a');
    await saveDraftFor(await sdbOf('a'), clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    const before = await rowsOf('a');
    const r = await call('a', 'POST', '/draft/activate', refOf(draft));
    expect([r.status, r.text]).toEqual([409, CHANGED]);
    expect(await rowsOf('a')).toEqual(before);
  });
});

describe('Privacy (023b)', () => {
  it("B sees nothing of A's plan, even with A's share_plan on", async () => {
    await seedPlans();
    await t.query(`update person set share_plan = true where id = '${hh.ids.personA}'`);
    expect(await get('b')).toEqual({ today: TODAY, active: null, draft: null });
  });

  it("B's calls with A's refs answer like random ones and never change A's or C's rows", async () => {
    await seedPlans();
    const { draft } = await get('a');
    const aRef = refOf(draft) ?? RANDOM;
    const snap = async () => [await rowsOf('a'), await rowsOf('c')];
    const before = await snap();
    for (const path of ['/draft/activate', '/draft/discard']) {
      const withA = await call('b', 'POST', path, aRef);
      const random = await call('b', 'POST', path, RANDOM);
      expect([withA.status, withA.text]).toEqual([404, NOT_FOUND]);
      expect(withA.text).toBe(random.text);
    }
    // B has a draft of their own: A's expect is just a wrong expect.
    await call('b', 'POST', '/draft/edits', { expect: null, edit: general('B') });
    const withA = await call('b', 'POST', '/draft/edits', { expect: aRef, edit: general('B') });
    const wrong = await call('b', 'POST', '/draft/edits', { expect: RANDOM, edit: general('B') });
    expect([withA.status, withA.text]).toEqual([409, CHANGED]);
    expect(withA.text).toBe(wrong.text);
    await call('b', 'GET', '');
    expect(await snap()).toEqual(before);
  });

  it('a forged personId is INVALID_BODY and writes nothing', async () => {
    await seedPlans();
    const before = [await rowsOf('a'), await rowsOf('b')];
    for (const body of [
      { expect: null, edit: general('B'), personId: hh.ids.personA },
      { expect: null, edit: { ...general('B'), personId: hh.ids.personA } },
    ]) {
      const r = await call('b', 'POST', '/draft/edits', body);
      expect([r.status, r.json.code]).toEqual([400, 'INVALID_BODY']);
      expect(r.text).not.toContain(hh.ids.personA);
    }
    expect([await rowsOf('a'), await rowsOf('b')]).toEqual(before);
  });

  it('no log line carries plan text, a rev or an id', async () => {
    const spies = (['error', 'info', 'log', 'warn'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const marked: PlanRulesContent = { ...SYNTHETIC_PLAN, notes: '§ nota marcada' };
    await saveDraftFor(await sdbOf('a'), clock, { content: marked, source: 'pdf' });
    const { draft } = await get('a');
    const ref = refOf(draft) ?? RANDOM;
    await call('a', 'POST', '/draft/edits', { expect: ref, edit: general('§ outra') });
    await call('a', 'POST', '/draft/edits', { expect: ref, edit: { kind: 'x', '§': 1 } });
    await call('a', 'POST', '/draft/activate', { ...ref, effectiveFrom: '§' });
    const now = await get('a');
    await call('a', 'POST', '/draft/activate', refOf(now.draft));
    await call('b', 'POST', '/draft/discard', ref);
    const lines = spies.flatMap((s) => s.mock.calls.flat().map(String)).join('\n');
    expect(lines).not.toMatch(/§|nota|Cereais|Arroz/);
    expect(lines).not.toContain(ref.rev);
    for (const id of Object.values(hh.ids)) expect(lines).not.toContain(id);
  });

  it('AC9: a corrupt history is 500 internal and logs the code only', async () => {
    const spies = (['error', 'info', 'log', 'warn'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    await seedPlans();
    const marked: PlanRulesContent = { ...SYNTHETIC_PLAN, notes: '§ nota marcada' };
    await saveDraftFor(await sdbOf('a'), clock, { content: marked, source: 'pdf' });
    // The schema forbids two active rows; drop the guard to forge one (the superseded v1).
    await t.query(`drop index plan_rules_version_one_active_key`);
    await t.query(
      `update plan_rules_version set status = 'active'
        where person_id = '${hh.ids.personA}' and status = 'superseded'`,
    );
    const { draft } = await get('a');
    const ref = refOf(draft) ?? RANDOM;
    const before = await rowsOf('a');
    for (const [path, body] of [
      ['/draft/activate', ref],
      ['/draft/edits', { expect: ref, edit: general('§ outra') }],
    ] as const) {
      for (const s of spies) s.mockClear();
      const r = await call('a', 'POST', path, body);
      expect([r.status, r.json]).toEqual([500, { error: 'internal' }]);
      const lines = spies.flatMap((s) => s.mock.calls.map((args) => args.map(String).join(' ')));
      expect(lines).toEqual(['plan: corruptHistory']);
    }
    expect(await rowsOf('a')).toEqual(before);
  });

  it('unauthenticated is 401', async () => {
    expect((await api(hh.h.app, 'GET', '/api/me/plan')).status).toBe(401);
    expect(
      (await api(hh.h.app, 'POST', '/api/me/plan/draft/discard', { body: RANDOM })).status,
    ).toBe(401);
  });

  it('every POST from a foreign origin is 403 and writes nothing', async () => {
    await seedPlans();
    const { draft } = await get('a');
    const before = await rowsOf('a');
    for (const [path, body] of [
      ['/draft/edits', { expect: refOf(draft), edit: general('x') }],
      ['/draft/activate', refOf(draft)],
      ['/draft/discard', refOf(draft)],
    ] as const) {
      const r = await api(hh.h.app, 'POST', `/api/me/plan${path}`, {
        cookie: hh.cookies.a,
        origin: 'https://evil.example',
        body,
      });
      expect(r.status).toBe(403);
    }
    expect(await rowsOf('a')).toEqual(before);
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
    const r = await api(d.app, 'GET', '/api/me/plan', { cookie });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'no_household' });
  });

  it('property: random edit/activate/discard sequences by A and B keep the invariants', async () => {
    await seedPlans();
    const superseded = () =>
      t.query(`select id, content::text from plan_rules_version where status = 'superseded'`);
    const op = fc.record({
      who: fc.constantFrom<'a' | 'b'>('a', 'b'),
      action: fc.constantFrom('edit', 'editStale', 'activate', 'discard', 'invalid'),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 5 }), async (ops) => {
        const fixed = await superseded();
        const cRows = await rowsOf('c');
        for (const { who, action } of ops) {
          const aBefore = who === 'b' ? await rowsOf('a') : null;
          const { draft } = await get(who);
          const ref = refOf(draft);
          if (action === 'edit')
            await call(who, 'POST', '/draft/edits', { expect: ref, edit: general(who) });
          if (action === 'editStale')
            await call(who, 'POST', '/draft/edits', { expect: RANDOM, edit: general(who) });
          if (action === 'invalid')
            await call(who, 'POST', '/draft/edits', {
              expect: ref,
              edit: { kind: 'general', tolerancePct: 2, notes: null },
            });
          if (action === 'activate' || action === 'discard')
            await call(who, 'POST', `/draft/${action}`, ref ?? RANDOM);
          if (aBefore) expect(await rowsOf('a')).toEqual(aBefore);
        }
        const counts = await t.query<{ p: string; s: string; n: number }>(
          `select person_id::text as p, status as s, count(*)::int as n
             from plan_rules_version where status <> 'superseded' group by 1, 2`,
        );
        for (const c of counts) expect(c.n).toBeLessThanOrEqual(1);
        const now = await superseded();
        for (const row of fixed) expect(now).toContainEqual(row);
        expect(await rowsOf('c')).toEqual(cRows);
      }),
      { numRuns: 8, seed: 2026 },
    );
  });
});
