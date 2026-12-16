import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { foodsFixture } from '../../test/arbitraries/grocery';
import { plannedMeal } from '../../test/arbitraries/servings';
import type { PersonalMeal } from '../planner/types';
import type { RecipeContent } from '../recipes/types';
import {
  LIST_BOUNDS,
  ORIGINS,
  applyListOps,
  buildWeekList,
  cartExpired,
  defaultListWeek,
  listSections,
  lwwWins,
  mergeGenerated,
  originsOf,
  type GeneratedLine,
  type ListItem,
  type ListOp,
} from './list';
import { productIndex } from './products';
import { NO_USAGE } from './usage';
import { AISLES } from './aisles';
import { localIsoDate } from '../dates';

const TODAY = localIsoDate(1_800_000_000_000, 'Europe/Lisbon');

const RUN = { numRuns: 200, seed: 42_001 } as const;
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const FOODS = foodsFixture();

const CATALOG = [...FOODS].map(([id, f]) => ({ id, name: f.name, aliases: [] as string[] }));
const index = (recurring = false) =>
  productIndex({
    catalog: CATALOG,
    foods: FOODS,
    reference: [
      { name: 'Detergente', aisle: 'household' },
      { name: 'Champô', aisle: 'personalCare' },
    ],
    household: recurring
      ? [
          {
            key: 'name:detergente',
            custom: null,
            usage: NO_USAGE,
            recurring: { everyWeeks: 1, qty: 2, from: '2027-01-04' },
          },
        ]
      : [],
  });
const IDX = index();
const product = (key: string) => {
  const p = IDX.products.get(key);
  return p && { name: p.name, aisle: p.aisle, unit: p.unit };
};
const KEYS = ['name:detergente', 'name:champo', 'food:f-a', 'food:f-b', 'name:nope'] as const;
const opts = { now: NOW, product };

function item(o: Partial<ListItem> = {}): ListItem {
  return {
    id: 'i-1',
    start: '2027-01-04',
    key: 'food:f-a',
    name: 'Alpha',
    aisle: 'dryGoods',
    unit: 'g',
    qty: 500,
    packs: [],
    cooked: false,
    check: false,
    origins: ['meal'],
    uses: [],
    checked: false,
    checkedAt: 0,
    atHome: false,
    atHomeAt: 0,
    removed: false,
    removedAt: 0,
    ...o,
  };
}

const ids = ['a', 'b', 'c', 'd'] as const;
const atArb = fc.integer({ min: NOW - 8 * DAY, max: NOW + DAY });
const opArb: fc.Arbitrary<ListOp> = fc.oneof(
  fc.record({
    op: fc.constant('add' as const),
    id: fc.constantFrom(...ids),
    key: fc.constantFrom(...KEYS),
    at: atArb,
  }),
  fc.record({
    op: fc.constantFrom('check' as const, 'atHome' as const, 'remove' as const),
    id: fc.constantFrom(...ids),
    value: fc.boolean(),
    at: atArb,
  }),
);
const generated = [item({ id: 'g1' }), item({ id: 'g2', key: 'food:f-b', unit: 'ml' })];
const canon = (r: { items: readonly ListItem[] }) =>
  JSON.stringify([...r.items].sort((a, b) => (a.id < b.id ? -1 : 1)));

describe('lwwWins', () => {
  it('is a strict order on (at, value) with true above false', () => {
    expect(lwwWins({ at: 2, value: false }, { at: 1, value: true })).toBe(true);
    expect(lwwWins({ at: 1, value: false }, { at: 2, value: true })).toBe(false);
    expect(lwwWins({ at: 1, value: true }, { at: 1, value: false })).toBe(true);
    expect(lwwWins({ at: 1, value: false }, { at: 1, value: true })).toBe(false);
    expect(lwwWins({ at: 1, value: true }, { at: 1, value: true })).toBe(false);
  });
});

describe('applyListOps', () => {
  it('converges under any permutation and duplication of ops', () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 20 }), fc.nat(), (ops, seed) => {
        const shuffled = [...ops, ...ops.slice(0, seed % 5)].sort(
          (a, b) => ((a.at * (seed + 7)) % 13) - ((b.at * (seed + 7)) % 13),
        );
        expect(canon(applyListOps(generated, shuffled, opts))).toBe(
          canon(applyListOps(generated, ops, opts)),
        );
      }),
      RUN,
    );
  });

  it('is idempotent: replaying applied ops changes nothing', () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 20 }), (all) => {
        // Replays are exact only when no two adds compete for one key (the loser depends on state).
        const seen = new Set<string>();
        const ops = all.filter((o) => o.op !== 'add' || (!seen.has(o.key) && seen.add(o.key)));
        const once = applyListOps(generated, ops, opts);
        const twice = applyListOps(once.items, ops, opts);
        expect(canon(twice)).toBe(canon(once));
        expect(twice.applied).toBe(0);
      }),
      RUN,
    );
  });

  it('never touches unaddressed items and never over-counts applied plus ignored', () => {
    fc.assert(
      fc.property(fc.array(opArb, { maxLength: 20 }), (ops) => {
        const r = applyListOps(generated, ops, opts);
        expect(r.applied + r.ignored).toBeLessThanOrEqual(ops.length);
        for (const g of generated) {
          if (ops.some((o) => o.id === g.id && o.op !== 'add')) continue;
          expect(r.items.find((i) => i.id === g.id)).toEqual(g);
        }
      }),
      RUN,
    );
  });

  it('converges when the ops are split into any batches applied in any order', () => {
    fc.assert(
      fc.property(
        fc.array(opArb, { maxLength: 24 }),
        fc.array(fc.nat({ max: 3 }), { minLength: 24, maxLength: 24 }),
        fc.nat(),
        (all, cuts, seed) => {
          // Adds compete for keys and the cap depending on state, so batches carry register ops.
          const ops = all.filter((o) => o.op !== 'add');
          const base = [...generated, ...ids.map((id) => item({ id, key: `food:f-${id}` }))];
          const whole = applyListOps(base, ops, opts);
          const batches: ListOp[][] = [[], [], [], []];
          ops.forEach((o, n) => batches[cuts[n] ?? 0]?.push(o));
          const order = [0, 1, 2, 3].sort(
            (a, b) => (((a + 1) * (seed + 3)) % 5) - (((b + 1) * (seed + 3)) % 5),
          );
          let items: readonly ListItem[] = base;
          for (const b of order) items = applyListOps(items, batches[b] ?? [], opts).items;
          expect(canon({ items })).toBe(canon(whole));
        },
      ),
      RUN,
    );
  });

  it('a stale check or older value cannot reopen or override, but a newer one does, in any batch', () => {
    const rm = (value: boolean, at: number): ListOp => ({ op: 'remove', id: 'g1', value, at });
    const removed = applyListOps(generated, [rm(true, NOW - 5)], opts).items;
    expect(applyListOps(removed, [rm(false, NOW - 9)], opts).items[0]?.removed).toBe(true);
    expect(applyListOps(removed, [rm(false, NOW - 1)], opts).items[0]?.removed).toBe(false);
  });

  it('does not count harmless no-ops as ignored', () => {
    const t = (value: boolean, at: number): ListOp => ({ op: 'check', id: 'g1', value, at });
    const checked = applyListOps(generated, [t(true, NOW - 5)], opts).items;
    // Equal to the current state, and older with the same value: nothing was rejected.
    const same = applyListOps(checked, [t(true, NOW - 5), t(true, NOW - 9)], opts);
    expect(same).toMatchObject({ applied: 0, ignored: 0 });
    // Newer with the same value is applied, not ignored.
    expect(applyListOps(checked, [t(true, NOW - 2)], opts)).toMatchObject({
      applied: 1,
      ignored: 0,
    });
    // Older with a different value is a real rejection.
    expect(applyListOps(checked, [t(false, NOW - 9)], opts)).toMatchObject({
      applied: 0,
      ignored: 1,
    });
    // A replayed add of an existing id is idempotent, not a rejection.
    const added = applyListOps([], [{ op: 'add', id: 'a', key: 'name:champo', at: NOW - 3 }], opts);
    expect(
      applyListOps(added.items, [{ op: 'add', id: 'a', key: 'name:champo', at: NOW - 3 }], opts),
    ).toMatchObject({ applied: 0, ignored: 0 });
  });

  it('counts only real rejections: unknown ids, bad shape, too old, refused adds, past the cap', () => {
    const bad = { op: 'nope', id: 'x', at: NOW } as unknown as ListOp;
    const r = applyListOps(
      generated,
      [
        { op: 'check', id: 'zz', value: true, at: NOW },
        bad,
        { op: 'check', id: 'g1', value: true, at: NOW - 8 * DAY },
        { op: 'add', id: 'a', key: 'name:nope', at: NOW },
      ],
      opts,
    );
    expect(r).toMatchObject({ applied: 0, ignored: 4 });
  });

  it('ignores ops older than 7 days and clamps the future to now', () => {
    const old = applyListOps(
      generated,
      [{ op: 'check', id: 'g1', value: true, at: NOW - 7 * DAY - 1 }],
      opts,
    );
    expect(old.applied).toBe(0);
    expect(old.ignored).toBe(1);
    const future = applyListOps(
      generated,
      [{ op: 'check', id: 'g1', value: true, at: NOW + 99 * DAY }],
      opts,
    );
    expect(future.items.find((i) => i.id === 'g1')?.checkedAt).toBe(NOW);
  });

  it('a newer write wins whatever the arrival order; ties go to true', () => {
    const t = (value: boolean, at: number): ListOp => ({ op: 'check', id: 'g1', value, at });
    const a = applyListOps(generated, [t(true, NOW - 5), t(false, NOW - 3)], opts);
    const b = applyListOps(generated, [t(false, NOW - 3), t(true, NOW - 5)], opts);
    expect(a.items[0]?.checked).toBe(false);
    expect(canon(a)).toBe(canon(b));
    const tie = applyListOps(generated, [t(false, NOW - 3), t(true, NOW - 3)], opts);
    expect(tie.items[0]?.checked).toBe(true);
  });

  it('add takes name and aisle from the index, is idempotent on id and dedupes open keys', () => {
    const add = (id: string, key: string): ListOp => ({ op: 'add', id, key, at: NOW - 1 });
    const r = applyListOps([], [add('a', 'name:detergente'), add('b', 'name:detergente')], opts);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      id: 'a',
      start: null,
      name: 'Detergente',
      aisle: 'household',
      qty: null,
      origins: ['manual'],
    });
    expect(r.ignored).toBe(1);
    expect(applyListOps(r.items, [add('a', 'name:detergente')], opts).applied).toBe(0);
    expect(applyListOps([], [add('c', 'name:nope')], opts).items).toEqual([]);
    expect(applyListOps([], [add('c', 'bad')], opts).applied).toBe(0);
  });

  it('an expired cart item (checked 4 days ago) does not block a same-key add', () => {
    const first = applyListOps([], [{ op: 'add', id: 'a', key: 'name:champo', at: NOW - 3 }], opts);
    const DAY = 86_400_000;
    const old = first.items.map((i) => ({ ...i, checked: true, checkedAt: NOW - 4 * DAY }));
    const r = applyListOps(old, [{ op: 'add', id: 'b', key: 'name:champo', at: NOW - 1 }], opts);
    expect(r.applied).toBe(1);
    expect(r.items.some((i) => i.id === 'b')).toBe(true);
    const fresh = old.map((i) => ({ ...i, checkedAt: NOW - DAY }));
    expect(
      applyListOps(fresh, [{ op: 'add', id: 'b', key: 'name:champo', at: NOW - 1 }], opts).applied,
    ).toBe(0);
  });

  it('a removed manual item frees its key; the manual cap holds', () => {
    const first = applyListOps([], [{ op: 'add', id: 'a', key: 'name:champo', at: NOW - 3 }], opts);
    const removed = applyListOps(
      first.items,
      [{ op: 'remove', id: 'a', value: true, at: NOW - 2 }],
      opts,
    );
    const gone = applyListOps(
      removed.items,
      [{ op: 'add', id: 'b', key: 'name:champo', at: NOW - 1 }],
      opts,
    );
    expect(gone.items.filter((i) => !i.removed).map((i) => i.id)).toEqual(['b']);
    const full = Array.from({ length: LIST_BOUNDS.manualMax }, (_, n) =>
      item({ id: `m${String(n)}`, start: null, key: `name:x${String(n)}`, qty: null }),
    );
    expect(
      applyListOps(full, [{ op: 'add', id: 'z', key: 'name:champo', at: NOW }], opts).applied,
    ).toBe(0);
  });

  it('ignores ops past the batch cap and ops on unknown ids', () => {
    const many: ListOp[] = Array.from({ length: 101 }, () => ({
      op: 'check',
      id: 'g1',
      value: true,
      at: NOW,
    }));
    // Only the op past the cap is rejected; the 100 identical ones are one write plus harmless replays.
    expect(applyListOps(generated, many, opts)).toMatchObject({ applied: 1, ignored: 1 });
    expect(
      applyListOps(generated, [{ op: 'check', id: 'zz', value: true, at: NOW }], opts).applied,
    ).toBe(0);
  });
});

const line = (o: Partial<GeneratedLine> = {}): GeneratedLine => ({
  key: 'food:f-a',
  name: 'Alpha',
  aisle: 'dryGoods',
  unit: 'g',
  qty: 500,
  packs: [],
  cooked: false,
  check: false,
  origins: ['meal'],
  uses: [],
  ...o,
});

describe('mergeGenerated', () => {
  const mk = () => {
    let n = 0;
    return () => `new-${String(++n)}`;
  };
  const o = { now: NOW, start: '2027-01-04', newId: mk() };

  it('keeps id, atHome and removed; keeps checked only when qty did not grow', () => {
    const old = item({ checked: true, checkedAt: 5, atHome: true, atHomeAt: 6, qty: 500 });
    const same = mergeGenerated([old], [line({ qty: 400 })], o);
    expect(same).toHaveLength(1);
    expect(same[0]).toMatchObject({ id: 'i-1', checked: true, atHome: true, qty: 400 });
    const grew = mergeGenerated([old], [line({ qty: 600 })], o);
    expect(grew[0]).toMatchObject({ id: 'i-1', checked: false, atHome: true, qty: 600 });
  });

  it('drops unchecked lines no longer needed, keeps checked ones, adds new ones', () => {
    const unchecked = item({ id: 'u', key: 'food:f-b', unit: 'ml' });
    const checked = item({ id: 'c', key: 'food:f-c', unit: 'unit', checked: true, checkedAt: 1 });
    const out = mergeGenerated([unchecked, checked], [line()], o);
    expect(out.map((i) => i.id).sort()).toEqual(['c', 'new-1']);
  });

  it('leaves manual items alone', () => {
    const m = item({ id: 'm', start: null, key: 'name:champo' });
    expect(mergeGenerated([m], [], o)).toEqual([m]);
  });

  it('has no duplicate (key, unit), keeps checked lines and ids by (key, unit)', () => {
    const keyed = fc.record({
      key: fc.constantFrom('food:f-a', 'food:f-b', 'name:x'),
      unit: fc.constantFrom('g', 'ml', 'unit'),
    });
    const itemArb = fc
      .tuple(keyed, fc.boolean(), fc.integer({ min: 1, max: 9 }), fc.nat(99))
      .map(([k, checked, qty, n]) => item({ ...k, id: `o${String(n)}`, checked, qty }));
    const lineArb = fc
      .tuple(keyed, fc.integer({ min: 1, max: 9 }))
      .map(([k, qty]) => line({ ...k, qty }));
    fc.assert(
      fc.property(
        fc.uniqueArray(itemArb, { selector: (i) => `${i.key}${i.unit}`, maxLength: 5 }),
        fc.array(lineArb, { maxLength: 6 }),
        (old, lines) => {
          const out = mergeGenerated(old, lines, { ...o, newId: mk() });
          const keys = out.map((i) => `${i.key}|${i.unit}`);
          expect(new Set(keys).size).toBe(keys.length);
          for (const prev of old) {
            const now = out.find((i) => i.key === prev.key && i.unit === prev.unit);
            if (prev.checked) expect(now).toBeDefined();
            const nl = lines.find((l) => l.key === prev.key && l.unit === prev.unit);
            if (now && nl && prev.checked)
              expect(now.checked).toBe(nl.qty === null || nl.qty <= (prev.qty ?? 0));
            if (now) expect(now.id).toBe(prev.id);
          }
        },
      ),
      RUN,
    );
  });
});

describe('listSections', () => {
  it('puts each visible item in exactly one section, in aisle order, manual in both weeks', () => {
    const itemArb = fc
      .record({
        n: fc.nat(999),
        aisle: fc.constantFrom(...AISLES),
        start: fc.constantFrom<string | null>('2027-01-04', '2027-01-11', null),
        check: fc.boolean(),
        checked: fc.boolean(),
        atHome: fc.boolean(),
        removed: fc.boolean(),
      })
      .map((r) => item({ ...r, id: `x${String(r.n)}`, checkedAt: NOW }));
    fc.assert(
      fc.property(fc.uniqueArray(itemArb, { selector: (i) => i.id, maxLength: 12 }), (items) => {
        for (const start of ['2027-01-04', '2027-01-11']) {
          const s = listSections(items, start, '2027-01-05');
          const all = [...s.aisles.flatMap((a) => a.items), ...s.toCheck, ...s.cart, ...s.atHome];
          const ids = all.map((i) => i.id);
          expect(new Set(ids).size).toBe(ids.length);
          const expected = items.filter(
            (i) => !i.removed && (i.start === null || i.start === start),
          );
          expect(ids.sort()).toEqual(expected.map((i) => i.id).sort());
          const order = s.aisles.map((a) => AISLES.indexOf(a.aisle));
          expect(order).toEqual([...order].sort((a, b) => a - b));
        }
      }),
      RUN,
    );
  });

  it('hides manual items checked 3 or more days ago', () => {
    const at = Date.UTC(2027, 0, 1, 12);
    const m = item({ start: null, checked: true, checkedAt: at });
    expect(listSections([m], '2027-01-04', '2027-01-03').cart).toHaveLength(1);
    expect(listSections([m], '2027-01-04', '2027-01-04').cart).toHaveLength(0);
  });
});

describe('defaultListWeek', () => {
  const w = (start: string, status: 'none' | 'proposta' | 'aprovada', list: object | null = null) =>
    ({ start, status, list }) as const;
  it('is next week when it has a list or is approved, else this week', () => {
    expect(defaultListWeek([w('a', 'none'), w('b', 'aprovada')])).toBe('b');
    expect(defaultListWeek([w('a', 'none'), w('b', 'none', {})])).toBe('b');
    expect(defaultListWeek([w('a', 'aprovada'), w('b', 'proposta')])).toBe('a');
  });
});

const RECIPE = (name: string, foodId: string): RecipeContent =>
  ({
    v: 1,
    name,
    servings: 2,
    meals: ['lunch'],
    totalMinutes: 30,
    activeMinutes: 10,
    effort: 'easy',
    equipment: [],
    protein: 'vegetarian',
    tags: [],
    ingredients: [{ key: 'i1', name, qty: 200, unit: 'g', foodId }],
    steps: ['x'],
  }) as unknown as RecipeContent;

describe('buildWeekList', () => {
  const base = { index: IDX, foods: FOODS, from: '2027-01-04', start: '2027-01-04' } as const;

  // Sentinels that must never reach the output: personal recipe ids and names, member ids, plan text.
  const FOOD_IDS = ['f-a', 'f-b', 'f-c', 'f-d', 'f-e'] as const;
  const caseArb = fc.record({
    shared: fc.uniqueArray(fc.constantFrom(...FOOD_IDS), { minLength: 1, maxLength: 4 }),
    personal: fc.array(
      fc.record({
        food: fc.constantFrom(...FOOD_IDS),
        owner: fc.constantFrom('a', 'b'),
        scale: fc.double({ min: 0.5, max: 2, noNaN: true }),
        grams: fc.integer({ min: 1, max: 500 }),
        slot: fc.constantFrom('breakfast', 'snack'),
      }),
      { maxLength: 4 },
    ),
    members: fc.uniqueArray(
      fc.string({
        unit: fc.constantFrom('0', '1', '2', '3', 'a', 'b', 'c', 'd'),
        minLength: 4,
        maxLength: 6,
      }),
      {
        minLength: 2,
        maxLength: 2,
      },
    ),
  });
  function run(c: {
    shared: readonly string[];
    personal: readonly {
      food: string;
      owner: string;
      scale: number;
      grams: number;
      slot: string;
    }[];
    members: readonly string[];
  }) {
    const [ma = 'ma', mb = 'mb'] = c.members.map((h) => `MEMBER-${h}`);
    const rec = new Map<string, RecipeContent>();
    const meals = c.shared.map((food, n) => {
      rec.set(`shared-${food}`, RECIPE(`Shared ${food}`, food));
      return plannedMeal({
        key: `2027-01-0${String(4 + (n % 3))}:lunch`,
        recipeId: `shared-${food}`,
        eaters: [ma, mb],
      });
    });
    const personalMeals = c.personal.map((p, n): PersonalMeal => {
      const id = `PRIVREC-${String(n)}`;
      rec.set(id, RECIPE(`PRIVNAME-${String(n)}`, p.food));
      const owner = p.owner === 'a' ? ma : mb;
      return {
        key: `2027-01-04:${p.slot}:${owner}`,
        date: '2027-01-04',
        slot: p.slot as PersonalMeal['slot'],
        recipeId: id,
        scale: p.scale,
        items: [{ foodId: null, grams: p.grams, text: `§PLANTEXT-${String(n)}` } as never],
        gaps: [],
        fit: 'within',
        why: [],
      };
    });
    const out = buildWeekList({
      ...base,
      week: { meals, servings: [], personalMeals, recipes: rec, guests: [] },
    });
    return { out, ma, mb, sharedIds: [...c.shared.map((f) => `shared-${f}`)] };
  }

  it('never leaks personal recipes, member ids, plan text or the need; shape invariants hold', () => {
    fc.assert(
      fc.property(caseArb, (c) => {
        const { out, ma, mb, sharedIds } = run(c);
        const json = JSON.stringify(out);
        for (const banned of ['PRIVREC', 'PRIVNAME', 'PLANTEXT', '§', ma, mb])
          expect(json).not.toContain(banned);
        const seen = new Set<string>();
        for (const l of out.lines) {
          expect(Object.keys(l)).not.toContain('need');
          expect(l.origins.length).toBeGreaterThan(0);
          expect(l.origins.every((o) => ORIGINS.includes(o))).toBe(true);
          expect(l.uses.length).toBeLessThanOrEqual(LIST_BOUNDS.usesMax);
          expect(l.uses.every((u) => sharedIds.includes(u))).toBe(true);
          if (!l.origins.includes('meal')) expect(l.uses).toEqual([]);
          if (l.check) expect(l.qty).toBeNull();
          if (l.qty !== null) expect(Number.isFinite(l.qty) && l.qty > 0).toBe(true);
          const k = `${l.key}|${l.unit}`;
          expect(seen.has(k)).toBe(false);
          seen.add(k);
        }
        const sorted = [...out.lines].sort(
          (a, b) =>
            AISLES.indexOf(a.aisle) - AISLES.indexOf(b.aisle) ||
            (a.name.toLowerCase() < b.name.toLowerCase()
              ? -1
              : a.name.toLowerCase() > b.name.toLowerCase()
                ? 1
                : 0),
        );
        expect(out.lines.map((l) => AISLES.indexOf(l.aisle))).toEqual(
          sorted.map((l) => AISLES.indexOf(l.aisle)),
        );
      }),
      RUN,
    );
  });

  it('is invariant under member relabelling and personal-meal owner swaps', () => {
    fc.assert(
      fc.property(caseArb, (c) => {
        const base = run(c).out;
        const relabelled = run({ ...c, members: c.members.map((h) => `${h}z`) }).out;
        const swapped = run({
          ...c,
          personal: c.personal.map((p) => ({ ...p, owner: p.owner === 'a' ? 'b' : 'a' })),
        }).out;
        expect(relabelled).toEqual(base);
        expect(swapped).toEqual(base);
      }),
      RUN,
    );
  });

  it('personal-only demand adds lines with no uses and never changes shared `uses`', () => {
    fc.assert(
      fc.property(caseArb, (c) => {
        const withP = run(c).out.lines;
        const without = run({ ...c, personal: [] }).out.lines;
        for (const l of without) expect(withP.find((w) => w.key === l.key)?.uses).toEqual(l.uses);
        for (const l of withP)
          if (!without.some((w) => w.key === l.key)) expect(l.uses).toEqual([]);
      }),
      RUN,
    );
  });

  it('makes a recurring-only list when there is no week, with the recurring origin', () => {
    const { lines } = buildWeekList({ ...base, index: index(true), week: null });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ key: 'name:detergente', qty: 2, origins: ['recurring'] });
  });

  it('adds both origins when a meal and a recurring item share a key', () => {
    const idx = productIndex({
      catalog: CATALOG,
      foods: FOODS,
      reference: [],
      household: [
        {
          key: 'food:f-a',
          custom: null,
          usage: NO_USAGE,
          recurring: { everyWeeks: 1, qty: 500, from: '2027-01-04' },
        },
      ],
    });
    const { lines } = buildWeekList({
      ...base,
      index: idx,
      week: {
        meals: [plannedMeal({ recipeId: 'r-shared', eaters: ['m-a', 'm-b'] })],
        servings: [],
        personalMeals: [],
        recipes: new Map([['r-shared', RECIPE('Shared', 'f-a')]]),
        guests: [],
      },
    });
    expect(lines.find((l) => l.key === 'food:f-a')?.origins).toEqual(['meal', 'recurring']);
  });

  it('originsOf maps keys to origins', () => {
    const m = originsOf(
      [{ foodId: 'f-a', unit: 'g', qty: 1 }],
      [{ name: 'Sal', unit: 'unit', qty: 1 }],
      FOODS,
    );
    expect(m.get('food:f-a')).toEqual(['meal']);
    expect(m.get('name:sal')).toEqual(['recurring']);
  });
});

describe('manual bounds', () => {
  const m = (o: Partial<ListItem>) => item({ start: null, origins: ['manual'], ...o });
  const addArb = fc.record({
    op: fc.constant('add' as const),
    id: fc.constantFrom('a', 'b', 'c', 'd', 'e'),
    key: fc.constantFrom(...KEYS),
    at: fc.integer({ min: NOW - 6 * DAY, max: NOW }),
  });

  it('adds never exceed the cap or duplicate an open key', () => {
    fc.assert(
      fc.property(fc.array(fc.array(addArb, { maxLength: 30 }), { maxLength: 5 }), (batches) => {
        let items: readonly ListItem[] = [];
        for (const b of batches) items = applyListOps(items, b, opts).items;
        const open = items.filter((i) => i.start === null && !i.removed && !cartExpired(i, TODAY));
        expect(new Set(open.map((i) => i.key)).size).toBe(open.length);
        expect(open.length).toBeLessThanOrEqual(LIST_BOUNDS.manualMax);
      }),
      RUN,
    );
  });

  it('reopening is plain field last-write-wins, with no guard on other items', () => {
    const a = m({ id: 'a', key: 'food:f-a', removed: true, removedAt: 5 });
    const b = m({ id: 'b', key: 'food:f-a' });
    const r = applyListOps([a, b], [{ op: 'remove', id: 'a', value: false, at: NOW }], opts);
    expect(r.items.find((i) => i.id === 'a')?.removed).toBe(false);
  });

  it('caps stored manual rows', () => {
    const rows = Array.from({ length: LIST_BOUNDS.manualRowsMax }, (_, n) =>
      m({ id: `x${String(n)}`, key: `name:k${String(n)}`, removed: true, removedAt: 1 }),
    );
    const r = applyListOps(rows, [{ op: 'add', id: 'new', key: 'food:f-a', at: NOW }], opts);
    expect(r.items).toHaveLength(rows.length);
  });
});

describe('mergeGenerated other weeks', () => {
  it('leaves other weeks untouched and still builds this week', () => {
    const next = item({ id: 'n', start: '2027-01-11', key: 'food:f-a', unit: 'g', checked: false });
    const r = mergeGenerated([next], [line({ key: 'food:f-a', unit: 'g' })], {
      now: NOW,
      start: '2027-01-04',
      newId: () => 'new',
    });
    expect(r).toContainEqual(next);
    expect(r.find((i) => i.id === 'new')?.start).toBe('2027-01-04');
  });
});
