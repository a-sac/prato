/**
 * Spec 025f store half: what 025h's MCP capability will call. Synthetic names only; H1 = A, B.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scopedDb } from '../db/scoped.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { scopeForPerson } from '../db/test/scope.ts';
import {
  createSupplement,
  listSupplements,
  logsOn,
  sortForList,
  windowIssue,
  writeLog,
} from './store.ts';

let t: TestDb;
let ids: SeededHouseholds;

beforeEach(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
});
afterEach(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));
const spec = (name: string) => ({
  name,
  timing: { at: 'anytime' },
  frequency: { kind: 'asNeeded' },
});
const TODAY = '2026-12-02';

describe('supplement store', () => {
  it("records the log's source (claude for 025h) and replaces it on a second write", async () => {
    const a = await sdbOf(ids.personA);
    const created = await createSupplement(a, spec('Suplemento A'), 'self');
    if (!created.ok) throw new Error('create failed');
    const id = created.value.id;
    const w = await writeLog(
      a,
      { supplementId: id, date: TODAY, status: 'taken' },
      TODAY,
      'claude',
    );
    expect(w).toEqual({ ok: true, value: { supplementId: id, date: TODAY, status: 'taken' } });
    expect(await t.query('select status, source from supplement_log')).toEqual([
      { status: 'taken', source: 'claude' },
    ]);
    await writeLog(a, { supplementId: id, date: TODAY, status: 'skipped' }, TODAY, 'app');
    expect(await t.query('select status, source from supplement_log')).toEqual([
      { status: 'skipped', source: 'app' },
    ]);
    expect(await logsOn(a, TODAY)).toEqual([{ supplementId: id, date: TODAY, status: 'skipped' }]);
  });

  it("B's store never sees or logs A's items", async () => {
    const a = await sdbOf(ids.personA);
    const b = await sdbOf(ids.personB);
    const created = await createSupplement(a, spec('Suplemento A'), 'dietitian');
    if (!created.ok) throw new Error('create failed');
    expect(await listSupplements(b)).toEqual([]);
    expect(
      await writeLog(
        b,
        { supplementId: created.value.id, date: TODAY, status: 'taken' },
        TODAY,
        'app',
      ),
    ).toEqual({ ok: false, error: 'notFound' });
    expect(await logsOn(a, TODAY)).toEqual([]);
  });

  it('sortForList puts active items first, then by name key, then id', () => {
    const item = (id: string, name: string, stoppedOn: string | null) => ({
      id,
      spec: { name, timing: { at: 'anytime' as const }, frequency: { kind: 'daily' as const } },
      source: 'self' as const,
      stoppedOn,
    });
    const out = sortForList([
      item('3', 'b', '2026-01-01'),
      item('2', 'B', null),
      item('1', 'a', null),
      item('0', 'b', null),
    ]);
    expect(out.map((s) => s.id)).toEqual(['1', '0', '2', '3']);
  });

  it('windowIssue accepts today and 7 days back only', () => {
    expect(windowIssue(TODAY, TODAY)).toBeNull();
    expect(windowIssue('2026-11-25', TODAY)).toBeNull();
    expect(windowIssue('2026-11-24', TODAY)).toEqual({ code: 'tooOld', path: 'date' });
    expect(windowIssue('2026-12-03', TODAY)).toEqual({ code: 'futureDate', path: 'date' });
    expect(windowIssue(20261202, TODAY)).toEqual({ code: 'badDate', path: 'date' });
  });
});
