/**
 * Spec 022 AC2, AC8 (store half) and Privacy, and spec 023 AC8/AC10 (draft edits and discard):
 * the plan version store against PGlite. Synthetic plans only; activation is seeded through the
 * domain by a test helper.
 */
import { EMPTY_PLAN, fromDraftInput, toDraftDaily, type PlanRulesContent } from '@prato/domain';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SYNTHETIC_PLAN,
  validPlanArb,
} from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { scopedDb, type ScopedDb } from '../db/scoped.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import {
  discardDraftFor,
  editDraftFor,
  loadCurrent,
  loadHistory,
  saveDraftFor,
  type PlanStoreDb,
} from './store.ts';

let t: TestDb;
let ids: SeededHouseholds;
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 0, 2, 10, 0, tick++));

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));
const OTHER: PlanRulesContent = { ...SYNTHETIC_PLAN, notes: 'Outra nota' };
const BAD: PlanRulesContent = { ...SYNTHETIC_PLAN, tolerance: { pct: 0.5 } };

/** Every plan and profile row as text, for byte-level snapshot diffs. */
const snapshot = () =>
  t.query<Record<string, string>>(
    `select 'v' as t, id::text, person_id::text, version::text, status, based_on::text, source,
            effective_from::text, activated_at::text, content::text, created_at::text,
            updated_at::text
       from plan_rules_version
     union all
     select 'p', id::text, person_id::text, null, null, null, null, null, null, null,
            created_at::text, updated_at::text
       from nutrition_profile
     order by 1, 2`,
  );
const nonDrafts = () =>
  t.query<Record<string, string>>(
    `select id::text, person_id::text, version, status, based_on, source, effective_from::text,
            activated_at::text, content::text, created_at::text, updated_at::text
       from plan_rules_version where status <> 'draft' order by id`,
  );

describe('saveDraftFor (AC2)', () => {
  it('creates v1 with no base, then overwrites the same draft', async () => {
    const a = await sdbOf(ids.personA);
    expect(await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' })).toEqual({
      ok: true,
      value: { version: 1, basedOn: null, replaced: false },
    });
    const [first] = await loadHistory(a);
    expect(await saveDraftFor(a, clock, { content: OTHER, source: 'images' })).toEqual({
      ok: true,
      value: { version: 1, basedOn: null, replaced: true },
    });
    const h = await loadHistory(a);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({
      id: first?.id,
      personId: ids.personA,
      status: 'draft',
      source: 'images',
      content: OTHER,
      createdAt: first?.createdAt,
      activatedAt: null,
      effectiveFrom: null,
    });
    expect(h[0]?.updatedAt).not.toBe(first?.updatedAt);
  });

  it('a new draft is max + 1 based on the active version; non-drafts stay byte-identical', async () => {
    const a = await sdbOf(ids.personA);
    await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-05');
    await seedActivePlan(a, OTHER, '2026-02-01');
    const before = await nonDrafts();
    expect(before.map((r) => r.status).sort()).toEqual(['active', 'superseded']);
    const r = await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'claude' });
    expect(r).toEqual({ ok: true, value: { version: 3, basedOn: 2, replaced: false } });
    await saveDraftFor(a, clock, { content: OTHER, source: 'claude' });
    expect(await nonDrafts()).toEqual(before);
  });

  it('invalid content changes nothing and keeps the previous draft', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    const before = await snapshot();
    const r = await saveDraftFor(a, clock, { content: BAD, source: 'pdf' });
    expect(r).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'outOfBounds', path: 'tolerance.pct', params: { min: 0, max: 0.25 } }],
    });
    expect(await snapshot()).toEqual(before);
  });

  it("creates the person's nutrition_profile once (012 deferred it here)", async () => {
    const profiles = (p: string) =>
      t.query(`select 1 from nutrition_profile where person_id = '${p}'`);
    expect(await profiles(ids.personC)).toHaveLength(0);
    const c = await sdbOf(ids.personC);
    await saveDraftFor(c, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    await saveDraftFor(c, clock, { content: OTHER, source: 'pdf' });
    expect(await profiles(ids.personC)).toHaveLength(1);
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    expect(await profiles(ids.personA)).toHaveLength(1);
  });

  it("A's save never creates, reads or changes B's or C's rows", async () => {
    const b = await sdbOf(ids.personB);
    const c = await sdbOf(ids.personC);
    await seedActivePlan(b, OTHER, '2026-01-05');
    await saveDraftFor(b, clock, { content: OTHER, source: 'pdf' });
    await saveDraftFor(c, clock, { content: OTHER, source: 'pdf' });
    const others = async () => (await snapshot()).filter((r) => r.person_id !== ids.personA);
    const before = await others();
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    await saveDraftFor(a, clock, { content: BAD, source: 'pdf' });
    expect(await others()).toEqual(before);
    expect((await loadHistory(a)).every((v) => v.personId === ids.personA)).toBe(true);
    expect(await loadHistory(await sdbOf(ids.personB))).toHaveLength(2);
  });
});

describe('loadCurrent', () => {
  it('reads only the caller’s active version and open draft, never superseded rows', async () => {
    const a = await sdbOf(ids.personA);
    await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-05');
    await seedActivePlan(a, OTHER, '2026-01-12');
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    await seedActivePlan(await sdbOf(ids.personB), OTHER, '2026-01-05');
    expect((await loadHistory(a)).map((v) => v.status)).toEqual(['superseded', 'active', 'draft']);
    const current = await loadCurrent(a);
    expect(current.map((v) => [v.version, v.status, v.personId])).toEqual([
      [2, 'active', ids.personA],
      [3, 'draft', ids.personA],
    ]);
  });
});

describe('narrow capability (ADR-074)', () => {
  /** Only `scope`, `own` and a `transaction` whose callback gets the same minimum. */
  const narrow = (full: ScopedDb): PlanStoreDb => ({
    scope: full.scope,
    own: full.own,
    transaction: (fn) => full.transaction((tx) => fn(narrow(tx))),
  });

  it('saves and loads with no peer, sharing or invites in reach', async () => {
    const a = narrow(await sdbOf(ids.personA));
    let seen: string[] = [];
    const spy: PlanStoreDb = {
      ...a,
      transaction: (fn) =>
        a.transaction((tx) => {
          seen = Object.keys(tx);
          return fn(tx);
        }),
    };
    const r = await saveDraftFor(spy, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    expect(r).toEqual({ ok: true, value: { version: 1, basedOn: null, replaced: false } });
    expect(seen.sort()).toEqual(['own', 'scope', 'transaction']);
    expect(await loadHistory(a)).toHaveLength(1);
  });
});

describe('conflicts (AC2)', () => {
  /** `sdb` whose transactions insert a rival plan row before each of the first `n` inserts. */
  function withRivals(sdb: ScopedDb, n: number): { sdb: ScopedDb; attempts: () => number } {
    let attempts = 0;
    let rivals = n;
    const wrap = (inner: ScopedDb): ScopedDb => ({
      ...inner,
      own: {
        ...inner.own,
        insert: (async (name: string, values: never) => {
          if (name === 'plan_rules_version' && rivals > 0) {
            rivals--;
            await inner.own.insert('plan_rules_version', values);
          }
          return inner.own.insert(name as 'plan_rules_version', values);
        }) as ScopedDb['own']['insert'],
      },
    });
    return {
      sdb: {
        ...sdb,
        transaction: (fn) =>
          sdb.transaction((tx) => {
            attempts++;
            return fn(wrap(tx));
          }),
      },
      attempts: () => attempts,
    };
  }

  it('a 23505 retries once from a fresh read', async () => {
    const a = await sdbOf(ids.personA);
    const w = withRivals(a, 1);
    const r = await saveDraftFor(w.sdb, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    expect(r).toEqual({ ok: true, value: { version: 1, basedOn: null, replaced: false } });
    expect(w.attempts()).toBe(2);
    expect(await loadHistory(a)).toHaveLength(1);
  });

  it('a second 23505 is a conflict and writes nothing', async () => {
    const a = await sdbOf(ids.personA);
    const before = await snapshot();
    const w = withRivals(a, 2);
    expect(await saveDraftFor(w.sdb, clock, { content: SYNTHETIC_PLAN, source: 'pdf' })).toEqual({
      ok: false,
      error: 'conflict',
    });
    expect(w.attempts()).toBe(2);
    expect(await snapshot()).toEqual(before);
  });

  it('a draft that vanished before the overwrite is retried, then a conflict', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    const before = await snapshot();
    const gone: ScopedDb = {
      ...a,
      transaction: (fn) =>
        a.transaction((tx) => fn({ ...tx, own: { ...tx.own, update: () => Promise.resolve([]) } })),
    };
    expect(await saveDraftFor(gone, clock, { content: OTHER, source: 'pdf' })).toEqual({
      ok: false,
      error: 'conflict',
    });
    expect(await snapshot()).toEqual(before);
  });

  it('other database errors are not swallowed', async () => {
    const a = await sdbOf(ids.personA);
    const broken: ScopedDb = {
      ...a,
      transaction: () => Promise.reject(new Error('boom')),
    };
    await expect(
      saveDraftFor(broken, clock, { content: SYNTHETIC_PLAN, source: 'pdf' }),
    ).rejects.toThrow('boom');
  });
});

describe('AC8: saves never touch active or superseded rows', () => {
  it('holds over random save sequences for A and B', async () => {
    const a = await sdbOf(ids.personA);
    const b = await sdbOf(ids.personB);
    await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-05');
    await seedActivePlan(a, OTHER, '2026-02-01');
    await seedActivePlan(b, OTHER, '2026-01-05');
    const fixed = await nonDrafts();
    const op = fc.record({
      who: fc.constantFrom('a', 'b' as const),
      content: fc.oneof(validPlanArb, fc.constant(BAD)),
      source: fc.constantFrom('pdf', 'images', 'claude' as const),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(op, { maxLength: 4 }), async (ops) => {
        for (const o of ops) {
          const r = await saveDraftFor(o.who === 'a' ? a : b, clock, o);
          expect(r.ok).toBe(o.content !== BAD);
        }
        expect(await nonDrafts()).toEqual(fixed);
        const drafts = await t.query<{ person_id: string; version: number; based_on: number }>(
          `select person_id::text, version, based_on from plan_rules_version where status = 'draft'`,
        );
        for (const d of drafts) {
          expect(d.version).toBe(d.person_id === ids.personA ? 3 : 2);
          expect(d.based_on).toBe(d.person_id === ids.personA ? 2 : 1);
        }
      }),
      { numRuns: 30, seed: 2025 },
    );
  });
});

describe('authority (Risks)', () => {
  it('a draft imported through fromDraftInput keeps its labels in the database', async () => {
    const a = await sdbOf(ids.personA);
    const content = fromDraftInput({
      groups: [],
      slots: [],
      daily: {
        rest: { kcal: { min: 1800, max: 2000 }, proteinG: { min: 90, max: 110, estimated: true } },
      },
      rules: [],
    });
    await saveDraftFor(a, clock, { content, source: 'claude' });
    const [v] = await loadHistory(a);
    expect(v?.content.daily.rest).toEqual(content.daily.rest);
    expect(v?.content.daily.rest.kcal?.source).toBe('dietitian');
    expect(v?.content.daily.rest.proteinG?.source).toBe('estimated');
  });
});

describe('editDraftFor (spec 023 AC8)', () => {
  const general = (notes: string) => ({ kind: 'general', tolerancePct: null, notes }) as const;
  const refOf = async (sdb: ScopedDb) => {
    const d = (await loadCurrent(sdb)).find((v) => v.status === 'draft');
    if (!d) throw new Error('no draft');
    return { version: d.version, rev: d.updatedAt };
  };

  it('with no plan at all, edits EMPTY_PLAN into a manual v1 draft and creates the profile', async () => {
    const c = await sdbOf(ids.personC);
    const r = await editDraftFor(c, clock, { expect: null, edit: general('Nota') });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      version: 1,
      status: 'draft',
      source: 'manual',
      basedOn: null,
      content: { ...EMPTY_PLAN, notes: 'Nota' },
    });
    expect(r.value.updatedAt).toMatch(/\.\d{3}Z$/);
    expect(
      await t.query(`select 1 from nutrition_profile where person_id = '${ids.personC}'`),
    ).toHaveLength(1);
  });

  it('with only an active plan, edits a copy of it into a new draft; the active row is untouched', async () => {
    const a = await sdbOf(ids.personA);
    await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-05');
    const before = await nonDrafts();
    const r = await editDraftFor(a, clock, { expect: null, edit: general('Outra') });
    expect(r.ok && r.value).toMatchObject({ version: 2, basedOn: 1, source: 'manual' });
    // A `null` tolerance in a general edit removes it (the 10% default applies).
    expect(r.ok && r.value.content).toEqual({
      groups: SYNTHETIC_PLAN.groups,
      slots: SYNTHETIC_PLAN.slots,
      daily: SYNTHETIC_PLAN.daily,
      rules: SYNTHETIC_PLAN.rules,
      notes: 'Outra',
    });
    expect(await nonDrafts()).toEqual(before);
  });

  it('edits the open draft, keeps its source, and moves rev forward', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, () => new Date('2026-01-02T10:00:00.000Z'), {
      content: SYNTHETIC_PLAN,
      source: 'pdf',
    });
    const ref = await refOf(a);
    // Same millisecond as the draft: rev must still change.
    const r = await editDraftFor(a, () => new Date('2026-01-02T10:00:00.000Z'), {
      expect: ref,
      edit: { kind: 'daily', daily: toDraftDaily(SYNTHETIC_PLAN.daily) },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.source).toBe('pdf');
    expect(r.value.version).toBe(ref.version);
    expect(r.value.updatedAt).not.toBe(ref.rev);
    expect(r.value.content).toEqual(SYNTHETIC_PLAN);
  });

  it('a stale or missing expect is changed and writes nothing', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    const ref = await refOf(a);
    const before = await snapshot();
    for (const expect_ of [
      null,
      { ...ref, rev: '2020-01-01T00:00:00.000Z' },
      { ...ref, version: ref.version + 1 },
    ]) {
      expect(await editDraftFor(a, clock, { expect: expect_, edit: general('x') })).toEqual({
        ok: false,
        error: 'changed',
      });
    }
    expect(await snapshot()).toEqual(before);
    // An expect when there is no draft is changed too.
    const c = await sdbOf(ids.personC);
    expect(await editDraftFor(c, clock, { expect: ref, edit: general('x') })).toEqual({
      ok: false,
      error: 'changed',
    });
  });

  it('badIndex and invalid write nothing', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    const ref = await refOf(a);
    const before = await snapshot();
    expect(
      await editDraftFor(a, clock, { expect: ref, edit: { kind: 'rule', index: 9, item: null } }),
    ).toEqual({ ok: false, error: 'badIndex' });
    const bad = await editDraftFor(a, clock, {
      expect: ref,
      edit: { kind: 'general', tolerancePct: 50, notes: null },
    });
    expect(bad).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'outOfBounds', path: 'tolerance.pct', params: { min: 0, max: 0.25 } }],
    });
    expect(await snapshot()).toEqual(before);
  });

  it('loses the race to a rival save between read and write (CAS)', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    const ref = await refOf(a);
    // A rival (e.g. MCP save_draft) commits inside our transaction, after our read.
    const racing: ScopedDb = {
      ...a,
      transaction: (fn) =>
        a.transaction((tx) =>
          fn({
            ...tx,
            own: {
              ...tx.own,
              update: (async (name: 'plan_rules_version', set: never, where: never) => {
                await tx.own.update(name, { updatedAt: new Date('2027-01-01T00:00:00Z') }, (c, o) =>
                  o.eq(c.status, 'draft'),
                );
                return tx.own.update(name, set, where);
              }) as ScopedDb['own']['update'],
            },
          }),
        ),
    };
    const before = await snapshot();
    expect(await editDraftFor(racing, clock, { expect: ref, edit: general('x') })).toEqual({
      ok: false,
      error: 'changed',
    });
    expect(await snapshot()).toEqual(before);
  });

  it("A's edits never change B's or C's rows", async () => {
    const b = await sdbOf(ids.personB);
    await seedActivePlan(b, OTHER, '2026-01-05');
    await saveDraftFor(b, clock, { content: OTHER, source: 'pdf' });
    await saveDraftFor(await sdbOf(ids.personC), clock, { content: OTHER, source: 'pdf' });
    const others = async () => (await snapshot()).filter((r) => r.person_id !== ids.personA);
    const before = await others();
    const a = await sdbOf(ids.personA);
    await editDraftFor(a, clock, { expect: null, edit: general('A') });
    await editDraftFor(a, clock, { expect: await refOf(b), edit: general('A') });
    expect(await others()).toEqual(before);
  });
});

describe('discardDraftFor (spec 023 AC10)', () => {
  it('deletes only the open draft with that version and rev', async () => {
    const a = await sdbOf(ids.personA);
    await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-05');
    await seedActivePlan(a, OTHER, '2026-02-01');
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    const draft = (await loadCurrent(a)).find((v) => v.status === 'draft');
    const fixed = await nonDrafts();
    expect(await discardDraftFor(a, { version: 3, rev: '2020-01-01T00:00:00.000Z' })).toEqual({
      ok: false,
      error: 'changed',
    });
    expect(await discardDraftFor(a, { version: 2, rev: draft?.updatedAt ?? '' })).toEqual({
      ok: false,
      error: 'notFound',
    });
    expect(await discardDraftFor(a, { version: 3, rev: draft?.updatedAt ?? '' })).toEqual({
      ok: true,
    });
    expect(await nonDrafts()).toEqual(fixed);
    expect((await loadHistory(a)).map((v) => v.status)).toEqual(['superseded', 'active']);
    expect(await discardDraftFor(a, { version: 3, rev: draft?.updatedAt ?? '' })).toEqual({
      ok: false,
      error: 'notFound',
    });
  });

  it("never deletes another person's draft", async () => {
    const b = await sdbOf(ids.personB);
    await saveDraftFor(b, clock, { content: OTHER, source: 'pdf' });
    const [bd] = await loadCurrent(b);
    const before = await snapshot();
    const a = await sdbOf(ids.personA);
    expect(
      await discardDraftFor(a, { version: bd?.version ?? 1, rev: bd?.updatedAt ?? '' }),
    ).toEqual({ ok: false, error: 'notFound' });
    expect(await snapshot()).toEqual(before);
  });
});
