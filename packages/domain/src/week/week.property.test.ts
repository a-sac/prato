import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { plannerInputArb } from '../../test/arbitraries/planner';
import { RUNS } from '../../test/arbitraries/servings';
import { weekCaseArb } from '../../test/arbitraries/week';
import { addDays } from '../dates';
import { DEFAULT_SHARING, type SharingPrefs } from '../household/visibility';
import { generateWeek } from '../planner/generate';
import { cooksForOf } from '../planner/leftovers';
import type { PlanRulesContent } from '../plan-rules/types';
import { PERSONAL_SLOTS } from '../planner/types';
import {
  afterEdit,
  contextDrift,
  loadPersonWeekDoc,
  loadWeekDoc,
  setApproval,
  splitDraft,
  weekStatus,
  weekViewFor,
  withoutPastDays,
  type WeekDoc,
} from '.';

const OPTS = { numRuns: RUNS, seed: 33_001 } as const;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const todayArb = fc.integer({ min: -3, max: 10 });

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
/** A stored cell as a test may mutate it before reloading. */
interface MutableCell {
  key: string;
  kind: string;
  eaters: string[];
  recipeId: string | null;
  leftoverOf: string | null;
  cooksFor: string[];
  unfilled?: unknown;
}
/** Deep copy that keeps shared references (the domain tsconfig has no DOM/Node lib types). */
const structuredCopy = <T>(x: T): T =>
  (globalThis as unknown as { structuredClone: <U>(v: U) => U }).structuredClone(x);
/** Changes every number, string and array of `v` in place (a twin of A's person doc for W5). */
function mutateInPlace(v: unknown): void {
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  for (const [k, x] of Object.entries(o)) {
    if (typeof x === 'number') o[k] = x + 1;
    else if (typeof x === 'string') o[k] = `${x}-twin`;
    else if (Array.isArray(x) && x.every((e) => typeof e === 'string')) o[k] = [...x, '§twin'];
    else mutateInPlace(x);
  }
}
const toJson = (x: unknown): Json => JSON.parse(JSON.stringify(x)) as Json;

/** Every object node of a JSON value, with its path. */
function objects(v: Json, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(v)) return v.flatMap((x, i) => objects(x, [...path, i]));
  if (v !== null && typeof v === 'object')
    return [path, ...Object.entries(v).flatMap(([k, x]) => objects(x, [...path, k]))];
  return [];
}

/** String leaves whose own key (or array's key) is a closed id, key or code field. */
const CLOSED = new Set([
  'key',
  'mealKey',
  'memberId',
  'eaters',
  'approvedBy',
  'diners',
  'lunchboxes',
  'out',
  'cook',
  'date',
  'meal',
  'kind',
  'slot',
  'why',
  'relaxed',
  'unfilled',
  'fit',
  'unit',
  'start',
  'approvedAt',
  'value',
  'source',
]);
function closedStrings(v: Json, path: (string | number)[] = [], field = ''): (string | number)[][] {
  if (typeof v === 'string') return CLOSED.has(field) ? [path] : [];
  if (Array.isArray(v)) return v.flatMap((x, i) => closedStrings(x, [...path, i], field));
  if (v !== null && typeof v === 'object')
    return Object.entries(v).flatMap(([k, x]) => closedStrings(x, [...path, k], k));
  return [];
}

function at(root: Json, path: readonly (string | number)[]): Record<string | number, Json> {
  let node: Json = root;
  for (const k of path) node = (node as Record<string | number, Json>)[k] ?? null;
  return node as Record<string | number, Json>;
}

const mutated = (doc: Json, mut: (root: Json) => void): Json => {
  const j = clone(doc);
  mut(j);
  return j;
};

describe('week module properties (033a)', () => {
  it('W1: load*(splitDraft(d)) round-trips', () => {
    fc.assert(
      fc.property(weekCaseArb, ({ household, persons, memberIds }) => {
        expect(loadWeekDoc(clone(household), memberIds)).toEqual({ ok: true, value: household });
        for (const id of memberIds) {
          const p = persons[id];
          expect(p).toBeDefined();
          expect(loadPersonWeekDoc(clone(p), id, household.start)).toEqual({ ok: true, value: p });
        }
      }),
      OPTS,
    );
  });

  it('W2: load* is total over arbitrary JSON', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (raw) => {
        expect(loadWeekDoc(raw, ['m-a', 'm-b']).ok).toBe(false);
        expect(loadPersonWeekDoc(raw, 'm-a', '2027-01-04').ok).toBe(false);
      }),
      OPTS,
    );
  });

  it('W3: load* rejects any unknown key or mutated closed id/code', () => {
    fc.assert(
      fc.property(weekCaseArb, fc.nat(), fc.nat(), (c, i, j) => {
        const docs: [Json, (raw: unknown) => boolean][] = [
          [toJson(c.household), (r) => loadWeekDoc(r, c.memberIds).ok],
          ...c.memberIds.map((id): [Json, (raw: unknown) => boolean] => [
            toJson(c.persons[id]),
            (r) => loadPersonWeekDoc(r, id, c.household.start).ok,
          ]),
        ];
        for (const [doc, load] of docs) {
          const objs = objects(doc);
          const o = objs[i % objs.length] ?? [];
          expect(load(mutated(doc, (root) => (at(root, o).zqExtra = 1)))).toBe(false);
          const strs = closedStrings(doc);
          const s = strs[j % Math.max(1, strs.length)];
          if (s === undefined) continue;
          const parent = s.slice(0, -1);
          const leaf = s[s.length - 1] ?? '';
          expect(load(mutated(doc, (root) => (at(root, parent)[leaf] = 'zq-unknown')))).toBe(false);
        }
      }),
      OPTS,
    );
  });

  it('W4: the household doc holds no personal field and no plan text', () => {
    const marked = (rules: PlanRulesContent | null): PlanRulesContent | null => {
      if (!rules) return null;
      const TEXT = new Set(['name', 'food', 'measure', 'text', 'notes', 'method']);
      const go = (v: unknown, key: string): unknown => {
        if (typeof v === 'string') return TEXT.has(key) && v.length > 0 ? `§${v.slice(1)}` : v;
        if (Array.isArray(v)) return v.map((x) => go(x, key));
        if (v && typeof v === 'object')
          return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x, k)]));
        return v;
      };
      return go(rules, '') as PlanRulesContent;
    };
    const PRIVATE_KEYS = ['ruleShort', 'gaps', 'fit', 'items', 'slot', 'personal'];
    fc.assert(
      fc.property(plannerInputArb, (inp0) => {
        const inp = { ...inp0, eaters: inp0.eaters.map((e) => ({ ...e, rules: marked(e.rules) })) };
        const r = generateWeek(inp);
        if (!r.ok) return;
        const { household } = splitDraft(r.value, inp.days, []);
        const json = JSON.stringify(household);
        expect(json).not.toContain('§');
        for (const k of PRIVATE_KEYS) expect(json).not.toContain(`"${k}"`);
      }),
      OPTS,
    );
  });

  const sharingArb: fc.Arbitrary<SharingPrefs> = fc.record({
    personalMeals: fc.boolean(),
    portions: fc.boolean(),
    plan: fc.boolean(),
    goals: fc.boolean(),
    logs: fc.boolean(),
    supplements: fc.boolean(),
    training: fc.boolean(),
    measurements: fc.constantFrom('off', 'trend', 'full'),
  });

  it("W5: B's view never depends on A's person doc and hides exactly the AC6 fields", () => {
    const HIDDEN = ['cooksFor', 'leftoverOf', 'recipeId', 'unfilled', 'why'];
    fc.assert(
      fc.property(weekCaseArb, sharingArb, (c, sharingA) => {
        if (c.memberIds.length < 2) return;
        const [a, b] = c.memberIds as [string, string];
        const members = [
          { id: a, displayName: 'A', sharing: sharingA },
          { id: b, displayName: 'B', sharing: DEFAULT_SHARING },
        ];
        const pB = c.persons[b];
        if (!pB) throw new Error('no person doc');
        const view = weekViewFor(b, c.household, pB, members);
        // Twin: change every value of A's person doc in place (structuredCopy keeps any shared
        // references between the stored docs); B's view stays byte-identical.
        const twin = structuredCopy({ household: c.household, persons: c.persons });
        const twinB = twin.persons[b];
        if (!twinB) throw new Error('no person doc');
        const twinView = (): string =>
          JSON.stringify(weekViewFor(b, twin.household, twinB, members));
        const viewBefore = twinView();
        expect(viewBefore).toBe(JSON.stringify(view));
        mutateInPlace(twin.persons[a]);
        expect(twinView()).toBe(viewBefore);
        expect(JSON.stringify(view)).not.toMatch(
          new RegExp(`\\d{4}-\\d{2}-\\d{2}:(${PERSONAL_SLOTS.join('|')}):${a}`),
        );
        for (const v of view.meals) {
          const stored = c.household.meals.find((m) => m.key === v.key);
          expect(stored).toBeDefined();
          if (!stored) continue;
          const hides =
            stored.kind !== 'shared' && stored.eaters[0] === a && !sharingA.personalMeals;
          const want = Object.keys(stored)
            .filter((k) => !hides || !HIDDEN.includes(k))
            .sort();
          expect(Object.keys(v).sort()).toEqual(want);
        }
        expect(view.mine.meals.every((m) => m.key.endsWith(`:${b}`))).toBe(true);
        expect(view.mine.servings.every((s) => s.memberId === b)).toBe(true);
      }),
      OPTS,
    );
  });

  it("W5b: B's view never links a cell to one of A's hidden single-eater cells", () => {
    const linkArb = fc.array(fc.tuple(fc.nat(), fc.nat(), fc.boolean()), { maxLength: 6 });
    fc.assert(
      fc.property(weekCaseArb, sharingArb, linkArb, (c, sharingA, links) => {
        if (c.memberIds.length < 2) return;
        const [a, b] = c.memberIds as [string, string];
        const doc = clone(c.household) as unknown as { meals: MutableCell[] };
        const n = doc.meals.length;
        if (n < 2) return;
        for (const [i, j, asLeftover] of links) {
          const from = doc.meals[i % n];
          const to = doc.meals[j % n];
          if (!from || !to || from.key === to.key) continue;
          if (asLeftover) {
            from.leftoverOf = to.key;
            from.recipeId = to.recipeId;
            if ('unfilled' in to) from.unfilled = to.unfilled;
            else delete from.unfilled;
          } else from.leftoverOf = null;
        }
        // 032c: `cooksFor` is derived from `leftoverOf` (the loader refuses anything else).
        const covers = cooksForOf(doc.meals);
        doc.meals.forEach((m, i) => (m.cooksFor = [...(covers[i] ?? [])]));
        const loaded = loadWeekDoc(doc, c.memberIds);
        if (!loaded.ok) return;
        const hiddenA = new Set(
          sharingA.personalMeals
            ? []
            : loaded.value.meals
                .filter((m) => m.kind !== 'shared' && m.eaters[0] === a)
                .map((m) => m.key),
        );
        const members = [
          { id: a, displayName: 'A', sharing: sharingA },
          { id: b, displayName: 'B', sharing: DEFAULT_SHARING },
        ];
        const view = weekViewFor(b, loaded.value, c.persons[b] ?? null, members);
        for (const v of view.meals) {
          if (v.leftoverOf) expect(hiddenA.has(v.leftoverOf)).toBe(false);
          for (const k of v.cooksFor ?? []) expect(hiddenA.has(k)).toBe(false);
        }
      }),
      OPTS,
    );
  });

  it("W5c: a shared leftover of A's hidden lunch box does not reveal it to B", () => {
    fc.assert(
      fc.property(weekCaseArb, (c) => {
        if (c.memberIds.length < 2) return;
        const [a, b] = c.memberIds as [string, string];
        const doc = clone(c.household) as unknown as { meals: MutableCell[] };
        const src = doc.meals.find((m) => m.kind !== 'shared' && m.eaters[0] === a);
        const dst = doc.meals.find((m) => m.kind === 'shared');
        if (!src || !dst || src.recipeId === null) return;
        Object.assign(dst, {
          leftoverOf: src.key,
          recipeId: src.recipeId,
          cooksFor: [],
          why: ['leftover'],
        });
        delete dst.unfilled;
        // 032c: `cooksFor` is derived from `leftoverOf` (the loader refuses anything else).
        const covers = cooksForOf(doc.meals);
        doc.meals.forEach((m, i) => (m.cooksFor = [...(covers[i] ?? [])]));
        const loaded = loadWeekDoc(doc, c.memberIds);
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) return;
        const members = [
          { id: a, displayName: 'A', sharing: { ...DEFAULT_SHARING, personalMeals: false } },
          { id: b, displayName: 'B', sharing: DEFAULT_SHARING },
        ];
        const view = weekViewFor(b, loaded.value, c.persons[b] ?? null, members);
        const shared = view.meals.find((m) => m.key === dst.key);
        expect(shared?.leftoverOf).toBeNull();
        expect(shared?.cooksFor).toEqual([]);
        expect(shared?.why).not.toContain('leftover');
        // A sees their own links unchanged.
        const own = weekViewFor(a, loaded.value, c.persons[a] ?? null, members);
        expect(own.meals.find((m) => m.key === dst.key)?.leftoverOf).toBe(src.key);
        expect(own.meals.find((m) => m.key === dst.key)?.why).toEqual(['leftover']);
      }),
      OPTS,
    );
  });

  it('W6: approval is aprovada iff all approved at some point, monotone, never clears the editor', () => {
    const MEMBERS = ['m-a', 'm-b'];
    const opArb = fc.oneof(
      fc.record({
        t: fc.constant('approve' as const),
        id: fc.constantFrom(...MEMBERS, 'm-x'),
        on: fc.boolean(),
      }),
      fc.record({
        t: fc.constant('edit' as const),
        id: fc.constantFrom(...MEMBERS),
        kind: fc.constantFrom('shared', 'individual', 'lunchbox', 'personal' as const),
      }),
    );
    fc.assert(
      fc.property(weekCaseArb, fc.array(opArb, { maxLength: 12 }), (c, ops) => {
        let doc: WeekDoc = c.household;
        let reached = false;
        for (const op of ops) {
          const before = weekStatus(doc, MEMBERS);
          if (op.t === 'approve') doc = setApproval(doc, MEMBERS, op.id, op.on, c.household.start);
          else {
            const had = doc.approvedBy.includes(op.id);
            doc = afterEdit(doc, MEMBERS, op.id, op.kind);
            if (had) expect(doc.approvedBy).toContain(op.id);
          }
          if (MEMBERS.every((m) => doc.approvedBy.includes(m))) reached = true;
          const after = weekStatus(doc, MEMBERS);
          if (before === 'aprovada') expect(after).toBe('aprovada');
          expect(after === 'aprovada').toBe(reached);
          expect(doc.approvedBy.every((id) => MEMBERS.includes(id))).toBe(true);
          if (c.memberIds.length === 2) expect(loadWeekDoc(clone(doc), MEMBERS).ok).toBe(true);
        }
      }),
      OPTS,
    );
  });

  it('W7: withoutPastDays keeps today and later; a stored week never drifts from itself', () => {
    fc.assert(
      fc.property(weekCaseArb, todayArb, (c, n) => {
        const today = addDays(c.household.start, n);
        const out = withoutPastDays(c.inp.days, today);
        out.forEach((d, i) => {
          if (d.date >= today) expect(d).toEqual(c.inp.days[i]);
          else
            for (const meal of ['lunch', 'dinner'] as const) {
              expect(d.meals[meal].diners).toEqual([]);
              expect(d.meals[meal].lunchboxes).toEqual([]);
            }
        });
        expect(contextDrift(c.household, c.household.days, today)).toBe(false);
        expect(contextDrift(c.household, out, today)).toBe(false);
      }),
      OPTS,
    );
  });
});
