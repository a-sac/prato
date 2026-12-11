/**
 * Spec 033b: the trusted planner capability (`sdb.weekPlanning`, ADR-051/067). Constraints cover
 * exactly the caller's household, are never serialisable, and never read stored week docs (a
 * corrupt one must not block the regenerate that replaces it); writes stay inside the household.
 */
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';
import { scopeForPerson } from './test/scope.ts';
import { scopedDb } from './scoped.ts';

const START = '2026-03-02';
let t: TestDb;
let ids: SeededHouseholds;

beforeAll(async () => {
  t = await createTestDb();
  ids = await seedHouseholds(t.db);
}, 120_000);
afterAll(async () => {
  await t.close();
});

const sdbOf = async (personId: string) => scopedDb(t.db, await scopeForPerson(t.db, personId));

describe('weekPlanning.constraints', () => {
  it('lists exactly the caller household members, owner first, for any member', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('a', 'b', 'c' as const), async (who) => {
        const id = { a: ids.personA, b: ids.personB, c: ids.personC }[who];
        const c = await (await sdbOf(id)).weekPlanning.constraints();
        const expected = who === 'c' ? [ids.personC] : [ids.personA, ids.personB];
        expect(c.memberIds).toEqual(expected);
        expect(c.eaters.map((e) => e.memberId)).toEqual(expected);
        expect(Object.keys(c.prefs).sort()).toEqual([...expected].sort());
        expect(() => JSON.stringify(c)).toThrow('week_constraints_not_serialisable');
        expect(Object.isFrozen(c)).toBe(true);
      }),
      { numRuns: 12 },
    );
  });

  it('ignores stored person docs, even one that fails to load', async () => {
    const [w] = await t.query<{ id: string }>(
      `insert into week_plan (household_id, start, doc) values ('${ids.h1}', '${START}', '{}')
       returning id`,
    );
    await t.query(
      `insert into week_plan_person (person_id, week_plan_id, doc)
       values ('${ids.personB}', '${w?.id ?? ''}', '{"v":1,"secret":"Pessoa B"}')`,
    );
    const c = await (await sdbOf(ids.personA)).weekPlanning.constraints();
    expect(c.memberIds).toEqual([ids.personA, ids.personB]);
    expect(Object.keys(c).sort()).toEqual(['eaters', 'memberIds', 'prefs']);
  });
});
