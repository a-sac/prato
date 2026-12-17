/**
 * Spec 023 AC9: the activation module against PGlite. Synthetic plans only. A and B in H1, C in H2.
 */
import type { PlanRulesContent } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SYNTHETIC_PLAN } from '../../../../packages/domain/test/arbitraries/plan-rules.ts';
import { scopedDb, type ScopedDb } from '../db/scoped.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { seedActivePlan } from '../db/test/plan-rules.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import { loadCurrent, loadHistory, saveDraftFor } from '../plan-rules/store.ts';
import { activateDraftFor } from './activate.ts';

let t: TestDb;
let ids: SeededHouseholds;
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 0, 20, 10, 0, tick++));
const TODAY = '2026-01-20';

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));
const OTHER: PlanRulesContent = { ...SYNTHETIC_PLAN, notes: 'Outra nota' };

const rows = () =>
  t.query<Record<string, string>>(
    `select id::text, person_id::text, version, status, effective_from::text,
            activated_at::text, content::text, updated_at::text
       from plan_rules_version order by person_id, version`,
  );

async function draftRef(sdb: ScopedDb) {
  const d = (await loadCurrent(sdb)).find((v) => v.status === 'draft');
  if (!d) throw new Error('no draft');
  return { version: d.version, rev: d.updatedAt };
}

describe('activateDraftFor (AC9)', () => {
  it('activates the first draft from today by default', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    const ref = await draftRef(a);
    const r = await activateDraftFor(a, clock, TODAY, ref);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      version: 1,
      status: 'active',
      effectiveFrom: TODAY,
      source: 'pdf',
      content: SYNTHETIC_PLAN,
    });
    expect(r.value.updatedAt).not.toBe(ref.rev);
    expect(r.value.activatedAt).toBe(r.value.updatedAt);
    expect((await loadHistory(a)).map((v) => v.status)).toEqual(['active']);
  });

  it('supersedes the active version; its content stays byte-identical', async () => {
    const a = await sdbOf(ids.personA);
    await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-05');
    const contentOf = async (status: string) =>
      (await rows()).filter((r) => r.status === status).map((r) => r.content);
    const before = await contentOf('active');
    await saveDraftFor(a, clock, { content: OTHER, source: 'claude' });
    const r = await activateDraftFor(a, clock, TODAY, {
      ...(await draftRef(a)),
      effectiveFrom: '2026-01-10',
    });
    expect(r.ok && r.value).toMatchObject({ version: 2, effectiveFrom: '2026-01-10' });
    expect(await contentOf('superseded')).toEqual(before);
    expect((await loadHistory(a)).map((v) => v.status)).toEqual(['superseded', 'active']);
  });

  it('maps every failure and writes nothing', async () => {
    const a = await sdbOf(ids.personA);
    await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-05');
    await saveDraftFor(a, clock, { content: OTHER, source: 'claude' });
    const ref = await draftRef(a);
    const before = await rows();
    const cases: [object, unknown][] = [
      [
        { ...ref, version: 1 },
        { ok: false, error: 'notFound' },
      ],
      [
        { ...ref, version: 9 },
        { ok: false, error: 'notFound' },
      ],
      [
        { ...ref, rev: '2020-01-01T00:00:00.000Z' },
        { ok: false, error: 'changed' },
      ],
      [
        { ...ref, effectiveFrom: '2026-02-30' },
        { ok: false, error: 'badDate' },
      ],
      [
        { ...ref, effectiveFrom: 'hoje' },
        { ok: false, error: 'badDate' },
      ],
      [
        { ...ref, effectiveFrom: '2026-01-21' },
        { ok: false, error: 'badDate' },
      ],
      [
        { ...ref, effectiveFrom: '2026-01-04' },
        { ok: false, error: 'beforeActive', activeFrom: '2026-01-05' },
      ],
    ];
    for (const [req, out] of cases) {
      expect(
        await activateDraftFor(a, clock, TODAY, req as typeof ref),
        JSON.stringify(req),
      ).toEqual(out);
    }
    expect(await rows()).toEqual(before);
  });

  it('a draft that no longer validates is invalid', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    await t.query(
      `update plan_rules_version set content = jsonb_set(content, '{tolerance,pct}', '0.9')`,
    );
    const before = await rows();
    const r = await activateDraftFor(a, clock, TODAY, await draftRef(a));
    expect(r).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'outOfBounds', path: 'tolerance.pct', params: { min: 0, max: 0.25 } }],
    });
    expect(await rows()).toEqual(before);
  });

  it('corrupt history is corruptHistory', async () => {
    const a = await sdbOf(ids.personA);
    await saveDraftFor(a, clock, { content: SYNTHETIC_PLAN, source: 'pdf' });
    // Two drafts in memory: the store reads a forged duplicate.
    const forged: ScopedDb = {
      ...a,
      transaction: (fn) =>
        a.transaction((tx) =>
          fn({
            ...tx,
            own: {
              ...tx.own,
              select: (async (name: 'plan_rules_version', o: never) => {
                const rs = await tx.own.select(name, o);
                return [...rs, ...rs.map((r) => ({ ...r, id: `${r.id}x`, version: 7 }))];
              }) as ScopedDb['own']['select'],
            },
          }),
        ),
    };
    expect(await activateDraftFor(forged, clock, TODAY, await draftRef(a))).toEqual({
      ok: false,
      error: 'corruptHistory',
    });
  });

  it('a rival write between read and write loses the guard: changed, nothing written', async () => {
    const a = await sdbOf(ids.personA);
    await seedActivePlan(a, SYNTHETIC_PLAN, '2026-01-05');
    await saveDraftFor(a, clock, { content: OTHER, source: 'claude' });
    const ref = await draftRef(a);
    const before = await rows();
    let first = true;
    const racing: ScopedDb = {
      ...a,
      transaction: (fn) =>
        a.transaction((tx) =>
          fn({
            ...tx,
            own: {
              ...tx.own,
              update: (async (name: 'plan_rules_version', set: never, where: never) => {
                if (first) {
                  first = false;
                  // A re-import overwrote the draft after our read.
                  await tx.own.update(
                    name,
                    { updatedAt: new Date('2027-01-01T00:00:00Z') },
                    (c, o) => o.eq(c.status, 'draft'),
                  );
                }
                return tx.own.update(name, set, where);
              }) as ScopedDb['own']['update'],
            },
          }),
        ),
    };
    expect(await activateDraftFor(racing, clock, TODAY, ref)).toEqual({
      ok: false,
      error: 'changed',
    });
    expect(await rows()).toEqual(before);
  });

  it("never reads or writes another person's rows", async () => {
    const b = await sdbOf(ids.personB);
    await saveDraftFor(b, clock, { content: OTHER, source: 'pdf' });
    const bRef = await draftRef(b);
    const before = await rows();
    const a = await sdbOf(ids.personA);
    expect(await activateDraftFor(a, clock, TODAY, bRef)).toEqual({
      ok: false,
      error: 'notFound',
    });
    expect(await rows()).toEqual(before);
  });
});
