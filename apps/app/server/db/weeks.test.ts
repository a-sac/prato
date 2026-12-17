/**
 * Spec 033b: the trusted planner capability (`sdb.weekPlanning`, ADR-051/067). Constraints cover
 * exactly the caller's household, are never serialisable, and never read stored week docs (a
 * corrupt one must not block the regenerate that replaces it); writes stay inside the household.
 */
import { addDays, loadWeekDoc, weekdayOf } from '@prato/domain';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';
import { scopeForPerson } from './test/scope.ts';
import { scopedDb } from './scoped.ts';
import { sourceStamp } from './weeks.ts';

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
    expect(Object.keys(c).sort()).toEqual([
      'affinity',
      'eaters',
      'leftovers',
      'memberIds',
      'prefs',
    ]);
  });

  it('032c: reads eats_leftovers of the household members only, never onto the eaters', async () => {
    await t.query(`update person set eats_leftovers = false where id = '${ids.personB}'`);
    await t.query(`update person set eats_leftovers = false where id = '${ids.personC}'`);
    try {
      for (const id of [ids.personA, ids.personB]) {
        const c = await (await sdbOf(id)).weekPlanning.constraints();
        expect(c.leftovers).toEqual({ [ids.personA]: true, [ids.personB]: false });
        expect(c.eaters.every((e) => !('acceptsLeftovers' in e))).toBe(true);
      }
      const c = await (await sdbOf(ids.personC)).weekPlanning.constraints();
      expect(c.leftovers).toEqual({ [ids.personC]: false });
    } finally {
      await t.query(`update person set eats_leftovers = true`);
    }
  });
});

describe('weekPlanning.storedPersons / saveCell (033d)', () => {
  it('reads only the caller household, refuses serialisation, and fails closed on a bad doc', async () => {
    const [w] = await t.query<{ id: string }>(
      `insert into week_plan (household_id, start, doc) values ('${ids.h1}', '2026-03-09', '{}')
       returning id`,
    );
    await t.query(
      `insert into week_plan_person (person_id, week_plan_id, doc)
       values ('${ids.personA}', '${w?.id ?? ''}', '{"v":1,"meals":[],"servings":[],"ruleShort":[]}')`,
    );
    const a = await (await sdbOf(ids.personA)).weekPlanning.storedPersons('2026-03-09');
    expect(Object.keys(a.docs)).toEqual([ids.personA]);
    expect(a.revs).toEqual({ [ids.personA]: 0 });
    expect(() => JSON.stringify(a)).toThrow('week_persons_not_serialisable');
    const c = await (await sdbOf(ids.personC)).weekPlanning.storedPersons('2026-03-09');
    expect(c.docs).toEqual({});
    // The earlier test stored a doc that fails to load for B at START.
    await expect((await sdbOf(ids.personA)).weekPlanning.storedPersons(START)).rejects.toThrow(
      'week_doc_invalid',
    );
  });

  it('never writes a person row outside the household, and an own write needs the current rev', async () => {
    const sdbC = await sdbOf(ids.personC);
    const person = { v: 1 as const, meals: [], servings: [], ruleShort: [] };
    await expect(
      sdbC.weekPlanning.saveCell(
        '2026-03-09',
        0,
        {
          kind: 'cell',
          household: { start: '2026-03-09' } as never,
          persons: { [ids.personA]: person },
        },
        { [ids.personA]: 0 },
      ),
    ).rejects.toThrow();
    const sdbA = await sdbOf(ids.personA);
    expect(
      await sdbA.weekPlanning.saveCell(
        '2026-03-09',
        9,
        { kind: 'own', person },
        { [ids.personA]: 0 },
      ),
    ).toEqual({ ok: false, code: 'stale' });
    expect(
      await sdbA.weekPlanning.saveCell(
        '2026-03-09',
        0,
        { kind: 'own', person },
        { [ids.personA]: 0 },
      ),
    ).toEqual({ ok: true, rev: 0 });
    const [row] = await t.query<{ rev: number }>(
      `select p.rev from week_plan_person p join week_plan w on w.id = p.week_plan_id
       where w.start = '2026-03-09' and p.person_id = '${ids.personA}'`,
    );
    expect(row?.rev).toBe(1);
    const [plan] = await t.query<{ rev: number }>(
      `select rev from week_plan where start = '2026-03-09' and household_id = '${ids.h1}'`,
    );
    expect(plan?.rev).toBe(0);
  });
});

describe('weekPlanning.groceryInput / stamps (042c)', () => {
  const S = '2026-03-16';
  const personDoc = (meals: unknown[] = []) =>
    JSON.stringify({ v: 1, meals, servings: [], ruleShort: [] });
  const ctx = {
    attendance: {},
    diners: [],
    lunchboxes: [],
    out: [],
    cook: null,
    minutes: 0,
    quick: false,
  };
  /** A valid household doc with no cells (nobody home), so it needs no recipes. */
  const householdDoc = (start: string) => ({
    v: 1,
    start,
    seed: 0,
    days: [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const date = addDays(start, i);
      return {
        date,
        weekday: weekdayOf(date),
        holiday: false,
        away: false,
        meals: { lunch: ctx, dinner: ctx },
      };
    }),
    meals: [],
    servings: [],
    relaxed: [],
    stats: { cells: 0, filled: 0, known: 0, newDistinct: 0 },
    approvedBy: [],
    approvedAt: null,
  });
  /** A personal breakfast of `personId` on the week's Tuesday. */
  const breakfast = (personId: string, start: string, recipeId: string) => ({
    key: `${addDays(start, 1)}:breakfast:${personId}`,
    date: addDays(start, 1),
    slot: 'breakfast',
    recipeId,
    scale: 1,
    items: [],
    gaps: [],
    fit: null,
    why: [],
  });
  /** Seeds a week of `household` at `start` (doc as given) and person rows; returns its id. */
  async function seedWeek(
    household: string,
    start: string,
    doc: unknown,
    persons: readonly { id: string; doc: string; rev?: number }[] = [],
    rev = 0,
  ): Promise<string> {
    const text = JSON.stringify(doc).replaceAll("'", "''");
    const [w] = await t.query<{ id: string }>(
      `insert into week_plan (household_id, start, doc, rev)
       values ('${household}', '${start}', '${text}'::jsonb, ${String(rev)}) returning id`,
    );
    const id = w?.id ?? '';
    for (const p of persons)
      await t.query(
        `insert into week_plan_person (person_id, week_plan_id, doc, rev)
         values ('${p.id}', '${id}', '${p.doc.replaceAll("'", "''")}'::jsonb, ${String(p.rev ?? 0)})`,
      );
    return id;
  }

  it('the household doc fixture loads (guards the tests below)', () => {
    expect(loadWeekDoc(householdDoc('2026-05-04'), [ids.personA, ids.personB]).ok).toBe(true);
  });

  it('reads nothing for an absent week, and is never serialisable', async () => {
    const g = await (await sdbOf(ids.personA)).weekPlanning.groceryInput('2026-04-06');
    expect(g.week).toBeNull();
    expect(g.stamp).toBe(sourceStamp(null, []));
    expect(() => JSON.stringify(g)).toThrow('grocery_input_not_serialisable');
    expect(Object.isFrozen(g)).toBe(true);
  });

  it('fails closed on a household or person doc that does not load', async () => {
    const sdbA = await sdbOf(ids.personA);
    await seedWeek(ids.h1, '2026-04-13', {});
    await expect(sdbA.weekPlanning.groceryInput('2026-04-13')).rejects.toThrow('week_doc_invalid');
    await seedWeek(ids.h1, '2026-04-20', householdDoc('2026-04-20'), [
      { id: ids.personB, doc: JSON.stringify({ v: 1, meals: [{ key: 'bad' }] }) },
    ]);
    await expect(sdbA.weekPlanning.groceryInput('2026-04-20')).rejects.toThrow('week_doc_invalid');
  });

  it('stamps hash the week rev and the sorted member revs, scoped to the household', async () => {
    await seedWeek(
      ids.h1,
      S,
      {},
      [
        { id: ids.personA, doc: personDoc(), rev: 2 },
        { id: ids.personB, doc: personDoc(), rev: 7 },
      ],
      4,
    );
    const a = await (await sdbOf(ids.personA)).weekPlanning.stamps([S, '2026-04-06']);
    const b = await (await sdbOf(ids.personB)).weekPlanning.stamps([S]);
    const c = await (await sdbOf(ids.personC)).weekPlanning.stamps([S]);
    expect(a.get(S)).toBe(sourceStamp(4, [7, 2]));
    expect(a.get(S)).toBe(sourceStamp(4, [2, 7]));
    expect(a.get('2026-04-06')).toBe(sourceStamp(null, []));
    expect(b.get(S)).toBe(a.get(S));
    // H2 has no week there: C's stamp says so, whatever H1 holds.
    expect(c.get(S)).toBe(sourceStamp(null, []));
    expect(a.get(S)).toMatch(/^[0-9a-f]{32}$/);
    expect(
      new Set([sourceStamp(4, [2, 7]), sourceStamp(5, [2, 7]), sourceStamp(4, [2, 8])]).size,
    ).toBe(3);
    // Relabelling members (swapping whose row has which rev) keeps the stamp.
    expect(sourceStamp(4, [2, 7])).toBe(sourceStamp(4, [7, 2]));
  });

  it('never reads another household week or person row', async () => {
    const start = '2026-04-27';
    await seedWeek(ids.h1, start, householdDoc(start), [
      { id: ids.personA, doc: personDoc([breakfast(ids.personA, start, 'r-a')]), rev: 3 },
    ]);
    const sdbC = await sdbOf(ids.personC);
    const c = await sdbC.weekPlanning.groceryInput(start);
    expect(c.week).toBeNull();
    expect(c.stamp).toBe(sourceStamp(null, []));
    expect((await sdbC.weekPlanning.stamps([start])).get(start)).toBe(sourceStamp(null, []));
    expect(await sdbC.weekPlanning.stamps([])).toEqual(new Map());
  });

  it('flattens current members only, owner first, with H2 holding a week at the same start', async () => {
    const start = '2026-05-04';
    const h1 = await seedWeek(
      ids.h1,
      start,
      householdDoc(start),
      [
        // Row order B first: the output still follows membership order (owner first).
        { id: ids.personB, doc: personDoc([breakfast(ids.personB, start, 'r-b')]), rev: 5 },
        { id: ids.personA, doc: personDoc([breakfast(ids.personA, start, 'r-a')]), rev: 2 },
      ],
      3,
    );
    await seedWeek(
      ids.h2,
      start,
      householdDoc(start),
      [{ id: ids.personC, doc: personDoc([breakfast(ids.personC, start, 'r-c')]), rev: 9 }],
      8,
    );
    // A stray row of a non-member on H1's week (e.g. a member who left) is never read.
    await t.query(
      `insert into week_plan_person (person_id, week_plan_id, doc, rev)
       values ('${ids.personC}', '${h1}', '${personDoc([breakfast(ids.personC, start, 'r-x')])}'::jsonb, 1)`,
    );

    for (const self of [ids.personA, ids.personB]) {
      const sdb = await sdbOf(self);
      const g = await sdb.weekPlanning.groceryInput(start);
      expect(g.week?.personalMeals.map((m) => m.recipeId)).toEqual(['r-a', 'r-b']);
      expect((await sdb.weekPlanning.stamps([start])).get(start)).toBe(g.stamp);
      expect(g.week?.meals).toEqual([]);
      expect(g.week?.guests).toEqual([]);
      expect(g.stamp).toBe(sourceStamp(3, [5, 2]));
      expect(() => JSON.stringify(g.week)).toThrow('grocery_input_not_serialisable');
      expect(Object.isFrozen(g.week)).toBe(true);
    }
    const c = await (await sdbOf(ids.personC)).weekPlanning.groceryInput(start);
    expect(c.week?.personalMeals.map((m) => m.recipeId)).toEqual(['r-c']);
    expect(c.stamp).toBe(sourceStamp(8, [9]));
  });
});
