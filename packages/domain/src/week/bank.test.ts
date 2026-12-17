// 027d (ADR-109): bank refs in stored weeks. P2 (loader half), P6 and the unit cases.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { plannerInputArb } from '../../test/arbitraries/planner';
import { RUNS } from '../../test/arbitraries/servings';
import { START, servingsArb } from '../../test/arbitraries/week';
import { addDays } from '../dates';
import { checkAll } from '../planner';
import { generateWeek } from '../planner/generate';
import type { PlannerInput } from '../planner/types';
import { bankIdOf, bankRef } from '../recipes/pool';
import {
  adoptBankRefs,
  bankRefsOf,
  forCheck,
  loadPersonWeekDoc,
  loadWeekDoc,
  recentFrom,
  splitDraft,
  type WeekDoc,
} from '.';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** `list` with `recipeId` of entry `i` set to `id`. */
const withRecipe = <T extends { readonly recipeId: string | null }>(
  list: readonly T[],
  i: number,
  id: string,
): T[] => list.map((m, j) => (j === i ? { ...m, recipeId: id } : m));

/** 030 arbitraries with every unknown recipe as a bank ref and strict novelty. */
const bankInputArb = plannerInputArb.map((inp): PlannerInput => {
  const unknown = new Set(inp.recipes.filter((r) => !r.known).map((r) => r.id));
  const rename = (id: string) => (unknown.has(id) ? bankRef(id) : id);
  return {
    ...inp,
    recipes: inp.recipes.map((r) => ({ ...r, id: rename(r.id) })),
    eaters: inp.eaters.map((e) => ({ ...e, blocked: e.blocked.map(rename) })),
    novelty: { ...inp.novelty, strict: true },
  };
});

const weekArb = bankInputArb.chain((inp) => {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error('bankInputArb produced invalid input');
  return servingsArb(r.value).map((servings) => ({
    inp,
    memberIds: inp.eaters.map((e) => e.memberId),
    ...splitDraft(r.value, inp.days, servings),
  }));
});

/** The adoption map a server would build: every ref to a household id. */
const adoptAll = (doc: WeekDoc): Record<string, string> =>
  Object.fromEntries(bankRefsOf(doc).map((ref) => [ref, `h-${bankIdOf(ref) ?? ''}`]));

describe('bank refs in stored weeks (027d)', () => {
  it('P2 loader: generated refs load; a ref on a single-eater cell or in a person doc is badId', () => {
    let refs = 0;
    let moved = 0;
    fc.assert(
      fc.property(weekArb, ({ household, persons, memberIds }) => {
        expect(loadWeekDoc(clone(household), memberIds).ok).toBe(true);
        for (const id of memberIds)
          expect(loadPersonWeekDoc(clone(persons[id]), id, START).ok).toBe(true);
        const ref = bankRefsOf(household)[0];
        if (ref === undefined) return;
        refs += 1;
        const single = household.meals.findIndex((m) => m.kind !== 'shared');
        if (single >= 0) {
          moved += 1;
          const bad = { ...household, meals: withRecipe(household.meals, single, ref) };
          const r = loadWeekDoc(clone(bad), memberIds);
          expect(r.ok).toBe(false);
          if (!r.ok)
            expect(r.issues).toContainEqual({
              code: 'badId',
              path: `meals[${String(single)}].recipeId`,
            });
        }
        for (const id of memberIds) {
          const p = persons[id];
          if (!p || p.meals.length === 0) continue;
          const r = loadPersonWeekDoc(
            clone({ ...p, meals: withRecipe(p.meals, 0, ref) }),
            id,
            START,
          );
          expect(r.ok).toBe(false);
          if (!r.ok) expect(r.issues).toContainEqual({ code: 'badId', path: 'meals[0].recipeId' });
        }
      }),
      // Seeded: refs are rare in generated weeks, so unseeded counts dipped below 6 now and then.
      { numRuns: RUNS, seed: 27_004 },
    );
    expect(refs).toBeGreaterThan(5);
    expect(moved).toBeGreaterThan(2);
  }, 60_000);

  it('P6 adoptBankRefs: idempotent, recipeId only, loads, checkAll equal modulo renaming', () => {
    fc.assert(
      fc.property(weekArb, fc.nat(), ({ inp, household, persons, memberIds }, keep) => {
        const all = adoptAll(household);
        // Leave one ref unmapped to check that it stays.
        const left = Object.keys(all)[keep % Math.max(Object.keys(all).length, 1)];
        const map = Object.fromEntries(Object.entries(all).filter(([k]) => k !== left));
        const once = adoptBankRefs(household, map);
        expect(adoptBankRefs(once, map)).toEqual(once);
        expect(household).toEqual(adoptBankRefs(household, {}));
        once.meals.forEach((m, i) => {
          const before = household.meals[i];
          expect({ ...m, recipeId: null }).toEqual({ ...before, recipeId: null });
          const id = before?.recipeId ?? null;
          expect(m.recipeId).toBe(id !== null && id in map ? map[id] : id);
        });
        expect({ ...once, meals: [] }).toEqual({ ...household, meals: [] });
        if (left !== undefined) expect(bankRefsOf(once)).toEqual([left]);
        else expect(bankRefsOf(once)).toEqual([]);
        expect(loadWeekDoc(clone(once), memberIds).ok).toBe(true);

        const rename = (id: string) => map[id] ?? id;
        const renamed: PlannerInput = {
          ...inp,
          recipes: inp.recipes.map((r) => ({ ...r, id: rename(r.id) })),
          eaters: inp.eaters.map((e) => ({ ...e, blocked: e.blocked.map(rename) })),
        };
        expect(checkAll(...forCheck(once, persons), renamed)).toEqual(
          checkAll(...forCheck(household, persons), inp),
        );
      }),
      { numRuns: RUNS },
    );
  }, 60_000);

  it('bankRefsOf lists distinct valid refs on shared cells, sorted; adopt ignores non-ref keys', () => {
    const doc = {
      meals: [
        { kind: 'shared', recipeId: 'bank:b-2' },
        { kind: 'shared', recipeId: 'bank:b-1' },
        { kind: 'shared', recipeId: 'bank:b-2' },
        { kind: 'shared', recipeId: 'r-1' },
        { kind: 'shared', recipeId: null },
        { kind: 'individual', recipeId: 'bank:b-3' },
      ],
    } as unknown as WeekDoc;
    expect(bankRefsOf(doc)).toEqual(['bank:b-1', 'bank:b-2']);
    const out = adoptBankRefs(doc, { 'bank:b-1': 'h-1', 'r-1': 'h-9', toString: 'x' });
    expect(out.meals.map((m) => m.recipeId)).toEqual([
      'bank:b-2',
      'h-1',
      'bank:b-2',
      'r-1',
      null,
      'bank:b-3',
    ]);
  });

  it('loadWeekDoc: a malformed ref is badId even on a shared cell; a valid one loads', () => {
    const cases = fc.sample(weekArb, { numRuns: 50, seed: 27 }).flatMap((w) => {
      const i = w.household.meals.findIndex((m) => m.kind === 'shared' && m.recipeId !== null);
      return i < 0 ? [] : [{ ...w, i }];
    });
    expect(cases.length).toBeGreaterThan(0);
    for (const { household, memberIds, i } of cases.slice(0, 5)) {
      const put = (recipeId: string) => {
        const doc = { ...household, meals: withRecipe(household.meals, i, recipeId) };
        return loadWeekDoc(clone(doc), memberIds);
      };
      expect(put('bank:arroz-de-pato').ok).toBe(true);
      for (const bad of ['bank:', 'bank:Arroz', 'bank:a b', 'bank:a:b', `bank:${'a'.repeat(61)}`])
        expect(put(bad)).toEqual({
          ok: false,
          error: 'invalid',
          issues: [{ code: 'badId', path: `meals[${String(i)}].recipeId` }],
        });
    }
  });

  it('AC12 recentFrom maps a ref through alias; an unmapped ref stays itself', () => {
    const date = addDays(START, -2);
    const doc = {
      meals: [
        { kind: 'shared', recipeId: 'bank:b-1', date },
        { kind: 'shared', recipeId: 'bank:b-2', date },
        { kind: 'shared', recipeId: 'r-1', date },
      ],
    } as unknown as WeekDoc;
    expect(recentFrom([doc], START, { 'bank:b-1': 'h-1' })).toEqual([
      { recipeId: 'bank:b-2', date },
      { recipeId: 'h-1', date },
      { recipeId: 'r-1', date },
    ]);
    expect(recentFrom([doc], START)).toEqual([
      { recipeId: 'bank:b-1', date },
      { recipeId: 'bank:b-2', date },
      { recipeId: 'r-1', date },
    ]);
  });
});
