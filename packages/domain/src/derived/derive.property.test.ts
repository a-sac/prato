import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { derivedInputArb, foodArb, type DerivedInput } from '../../test/arbitraries/derived';
import { deepFreeze, markStrings } from '../../test/arbitraries/plan-rules';
import { copy } from '../../test/paths';
import { FOOD_BOUNDS } from '../foods/bounds';
import type { Food, Nutrients } from '../foods/types';
import { DAY_TYPES, MACRO_KEYS, type MacroKey, type PlanRulesContent } from '../plan-rules/types';
import { addValues, groupPortionProfile, scaleValue } from './compose';
import { deriveTargets } from './derive';
import type { DerivedMacros, DerivedTargets, DerivedValue } from './types';
import { effectiveTarget, targetsSideBySide } from './view';

const RUNS = { numRuns: 200, seed: 25_010 };
const EPS = 1e-9;
const NUTRIENT: Record<MacroKey, keyof Nutrients> = {
  kcal: 'energyKcal',
  proteinG: 'proteinG',
  carbsG: 'carbsG',
  fatG: 'fatG',
  fibreG: 'fibreG',
};

function run(input: DerivedInput): DerivedTargets {
  const r = deriveTargets(input.content, input.foods);
  if (!r.ok) throw new Error(`unexpected ${r.error}: ${JSON.stringify(r.issues)}`);
  return r.value;
}

const byId = (foods: readonly Food[]) => new Map(foods.map((f) => [f.id, f]));
const close = (a: number, b: number) =>
  Math.abs(a - b) <= EPS * Math.max(1, Math.abs(a), Math.abs(b));
const sameValue = (a: DerivedValue | null, b: DerivedValue | null): boolean =>
  a === null || b === null
    ? a === b
    : close(a.lo, b.lo) && close(a.mid, b.mid) && close(a.hi, b.hi);
const sameMacros = (a: DerivedMacros, b: DerivedMacros) =>
  MACRO_KEYS.every((k) => sameValue(a[k], b[k]));
const notBelow = (after: DerivedValue | null, before: DerivedValue | null) =>
  before === null ||
  (after !== null &&
    after.lo >= before.lo - EPS * before.lo &&
    after.mid >= before.mid - EPS * before.mid &&
    after.hi >= before.hi - EPS * before.hi);
const values = (d: DerivedTargets): (DerivedValue | null)[] =>
  DAY_TYPES.flatMap((t) => [
    ...d.days[t].slots.flatMap((s) => MACRO_KEYS.map((k) => s.macros[k])),
    ...MACRO_KEYS.map((k) => d.days[t].daily[k]),
  ]);
const slotMacros = (d: DerivedTargets, slotIndex: number) =>
  DAY_TYPES.flatMap((t) => d.days[t].slots.filter((s) => s.slotIndex === slotIndex));

/** Σ portions × profile for one slot of `content`, computed independently of `deriveTargets`. */
function expectedSlot(content: PlanRulesContent, slotIndex: number, foods: readonly Food[]) {
  const slot = content.slots[slotIndex];
  const map = byId(foods);
  const out = {} as Record<MacroKey, DerivedValue | null>;
  for (const k of MACRO_KEYS) {
    let acc: DerivedValue | null = null;
    slot?.exchanges.forEach((x, i) => {
      const g = content.groups.find((gr) => gr.id === x.groupId);
      const v = g ? scaleValue(groupPortionProfile(g, map)[k], x.portions) : null;
      acc = i === 0 ? v : addValues(acc, v);
    });
    out[k] = acc;
  }
  return out;
}

function pickOne<T>(xs: readonly T[], n: number): T {
  const x = xs[n % xs.length];
  if (x === undefined) throw new Error('empty');
  return x;
}

const mixed = derivedInputArb();
const allResolved = derivedInputArb({ resolved: 'all' });

describe('deriveTargets properties', () => {
  it('P1 every value is finite, ordered and within the food-bound ceiling', () => {
    fc.assert(
      fc.property(mixed, (input) => {
        const d = run(input);
        for (const v of values(d)) {
          if (v === null) continue;
          expect([v.lo, v.mid, v.hi].every(Number.isFinite)).toBe(true);
          expect(0 <= v.lo && v.lo <= v.mid && v.mid <= v.hi).toBe(true);
        }
        for (const s of d.days.rest.slots.concat(d.days.training.slots)) {
          const slot = input.content.slots[s.slotIndex];
          const grams = (slot?.exchanges ?? []).reduce((n, x) => {
            const g = input.content.groups.find((gr) => gr.id === x.groupId);
            return n + x.portions * Math.max(...(g?.equivalents ?? []).map((e) => e.grams));
          }, 0);
          for (const k of MACRO_KEYS) {
            const max = k === 'kcal' ? FOOD_BOUNDS.energyKcalMax : FOOD_BOUNDS.gramsMax;
            const hi = s.macros[k]?.hi;
            if (hi !== undefined) expect(hi).toBeLessThanOrEqual(((grams * max) / 100) * (1 + EPS));
          }
        }
      }),
      RUNS,
    );
  });

  it('P2 slots are Σ portions × profile and days are Σ slots', () => {
    fc.assert(
      fc.property(mixed, (input) => {
        const d = run(input);
        for (const t of DAY_TYPES) {
          const day = d.days[t];
          const used = day.slots.filter((s) => input.content.slots[s.slotIndex]?.exchanges.length);
          for (const s of day.slots) {
            if (!input.content.slots[s.slotIndex]?.exchanges.length) continue;
            expect(
              sameMacros(s.macros, expectedSlot(input.content, s.slotIndex, input.foods)),
            ).toBe(true);
          }
          for (const k of MACRO_KEYS) {
            const sum = used.reduce<DerivedValue | null | undefined>(
              (acc, s) => (acc === undefined ? s.macros[k] : addValues(acc, s.macros[k])),
              undefined,
            );
            expect(sameValue(day.daily[k], sum ?? null)).toBe(true);
            const daily = day.daily[k];
            if (used.length < day.slots.length && daily) expect(daily.partial).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });

  it('P2 splitting an exchange across a copy of its group leaves totals unchanged', () => {
    fc.assert(
      fc.property(mixed, fc.nat(), fc.nat(), (input, pick, cut) => {
        const c = input.content;
        const where = c.slots.flatMap((s, si) =>
          s.exchanges.flatMap((x, xi) => (x.portions >= 0.5 ? [{ si, xi, x }] : [])),
        );
        fc.pre(where.length > 0 && c.groups.length < 20);
        const { si, xi, x } = pickOne(where, pick);
        const quarters = x.portions * 4;
        const a = ((cut % (quarters - 1)) + 1) / 4;
        const src = pickOne(
          c.groups.filter((g) => g.id === x.groupId),
          0,
        );
        const split: PlanRulesContent = {
          ...c,
          groups: [...c.groups, { ...src, id: 'g-split' }],
          slots: c.slots.map((s, i) =>
            i !== si
              ? s
              : {
                  ...s,
                  exchanges: [
                    ...s.exchanges.map((e, j) => (j === xi ? { ...e, portions: a } : e)),
                    { groupId: 'g-split', portions: x.portions - a },
                  ],
                },
          ),
        };
        const before = run(input);
        const after = run({ content: split, foods: input.foods });
        for (const t of DAY_TYPES) {
          expect(sameMacros(after.days[t].daily, before.days[t].daily)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it('P2 merging two plans’ slot lists gives the sum of their rest dailies', () => {
    fc.assert(
      fc.property(
        mixed,
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        (input, side) => {
          const c = input.content;
          const part = (keep: boolean): DerivedInput => ({
            content: { ...c, slots: c.slots.filter((_, i) => (side[i] ?? false) === keep) },
            foods: input.foods,
          });
          const contributes = (p: DerivedInput) =>
            p.content.slots.some((s) => s.dayTypes.includes('rest') && s.exchanges.length > 0);
          const [a, b] = [part(true), part(false)];
          const full = run(input).days.rest.daily;
          const da = run(a).days.rest.daily;
          const db = run(b).days.rest.daily;
          for (const k of MACRO_KEYS) {
            const expected = !contributes(a)
              ? db[k]
              : !contributes(b)
                ? da[k]
                : addValues(da[k], db[k]);
            expect(sameValue(full[k], expected)).toBe(true);
          }
        },
      ),
      RUNS,
    );
  });

  it('P3 raising any portions never lowers the slot or its days', () => {
    fc.assert(
      fc.property(mixed, fc.nat(), fc.integer({ min: 1, max: 8 }), (input, pick, steps) => {
        const c = input.content;
        const where = c.slots.flatMap((s, si) => s.exchanges.map((x, xi) => ({ si, xi, x })));
        fc.pre(where.length > 0);
        const { si, xi, x } = pickOne(where, pick);
        const portions = Math.min(20, x.portions + steps / 4);
        const raised: PlanRulesContent = {
          ...c,
          slots: c.slots.map((s, i) =>
            i !== si
              ? s
              : { ...s, exchanges: s.exchanges.map((e, j) => (j === xi ? { ...e, portions } : e)) },
          ),
        };
        const before = run(input);
        const after = run({ content: raised, foods: input.foods });
        for (const t of DAY_TYPES) {
          for (const k of MACRO_KEYS) {
            expect(notBelow(after.days[t].daily[k], before.days[t].daily[k])).toBe(true);
          }
        }
        const pairs = slotMacros(before, si).map((s, i) => [s, slotMacros(after, si)[i]] as const);
        for (const [b, a] of pairs) {
          for (const k of MACRO_KEYS)
            expect(notBelow(a?.macros[k] ?? null, b.macros[k])).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it('P4 a 100 g equivalent at 1 portion gives exactly the food’s per-100 g values', () => {
    fc.assert(
      fc.property(foodArb(0), (food) => {
        const d = run({
          content: {
            groups: [
              { id: 'g', name: 'G', equivalents: [{ food: 'x', grams: 100, foodId: 'f-0' }] },
            ],
            slots: [
              { kind: 'lunch', dayTypes: ['rest'], exchanges: [{ groupId: 'g', portions: 1 }] },
            ],
            daily: { rest: {} },
            rules: [],
          },
          foods: [food],
        });
        for (const k of MACRO_KEYS) {
          const v = food.nutrients[NUTRIENT[k]];
          expect(d.days.rest.slots[0]?.macros[k]).toEqual({ lo: v, mid: v, hi: v, partial: false });
        }
      }),
      RUNS,
    );
  });

  it('P4 permuting equivalents or foods leaves every value unchanged', () => {
    fc.assert(
      fc.property(
        mixed.chain((input) =>
          fc.record({
            input: fc.constant(input),
            foods: fc.shuffledSubarray([...input.foods], {
              minLength: input.foods.length,
              maxLength: input.foods.length,
            }),
            groups: fc.tuple(
              ...input.content.groups.map((g) =>
                fc
                  .shuffledSubarray([...g.equivalents], {
                    minLength: g.equivalents.length,
                    maxLength: g.equivalents.length,
                  })
                  .map((equivalents) => ({ ...g, equivalents })),
              ),
            ),
          }),
        ),
        ({ input, foods, groups }) => {
          const a = run(input);
          const b = run({ content: { ...input.content, groups }, foods });
          for (const t of DAY_TYPES) {
            expect(sameMacros(a.days[t].daily, b.days[t].daily)).toBe(true);
            a.days[t].slots.forEach((s, i) => {
              expect(sameMacros(s.macros, b.days[t].slots[i]?.macros ?? s.macros)).toBe(true);
            });
          }
          expect(b.sources).toEqual(a.sources);
        },
      ),
      RUNS,
    );
  });

  it('P5 an unknown prescribed portion is null, never a number', () => {
    fc.assert(
      fc.property(allResolved, fc.nat(), (input, pick) => {
        const c = input.content;
        const used = c.groups.filter((g) =>
          c.slots.some((s) => s.exchanges.some((x) => x.groupId === g.id)),
        );
        fc.pre(used.length > 0);
        const target = pickOne(used, pick);
        const content: PlanRulesContent = {
          ...c,
          groups: c.groups.map((g) =>
            g.id !== target.id
              ? g
              : { ...g, equivalents: g.equivalents.map(({ food, grams }) => ({ food, grams })) },
          ),
        };
        const d = run({ content, foods: input.foods });
        for (const t of DAY_TYPES) {
          const day = d.days[t];
          const hit = day.slots.filter((s) =>
            c.slots[s.slotIndex]?.exchanges.some((x) => x.groupId === target.id),
          );
          for (const s of hit) for (const k of MACRO_KEYS) expect(s.macros[k]).toBeNull();
          if (hit.length > 0) for (const k of MACRO_KEYS) expect(day.daily[k]).toBeNull();
        }
      }),
      RUNS,
    );
  });

  it('P5 unresolving some equivalents gives partial values inside the resolved range', () => {
    fc.assert(
      fc.property(
        allResolved,
        fc.nat(),
        fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
        (input, pick, drop) => {
          const c = input.content;
          const used = c.groups.filter(
            (g) =>
              g.equivalents.length > 1 &&
              c.slots.some((s) => s.exchanges.some((x) => x.groupId === g.id)),
          );
          fc.pre(used.length > 0);
          const target = pickOne(used, pick);
          const mask = target.equivalents.map((_, i) => (i === 0 ? false : (drop[i] ?? true)));
          if (mask.every(Boolean) || !mask.some(Boolean)) mask[mask.length - 1] = true;
          const content: PlanRulesContent = {
            ...c,
            groups: c.groups.map((g) =>
              g.id !== target.id
                ? g
                : {
                    ...g,
                    equivalents: g.equivalents.map((e, i) =>
                      mask[i] ? { food: e.food, grams: e.grams } : e,
                    ),
                  },
            ),
          };
          const full = run(input);
          const part = run({ content, foods: input.foods });
          for (const t of DAY_TYPES) {
            part.days[t].slots.forEach((s, i) => {
              if (!c.slots[s.slotIndex]?.exchanges.some((x) => x.groupId === target.id)) return;
              for (const k of MACRO_KEYS) {
                const p = s.macros[k];
                const f = full.days[t].slots[i]?.macros[k];
                expect(p?.partial).toBe(true);
                if (!p || !f) throw new Error('resolved values expected');
                expect(p.lo).toBeGreaterThanOrEqual(f.lo * (1 - EPS));
                expect(p.hi).toBeLessThanOrEqual(f.hi * (1 + EPS));
              }
            });
          }
        },
      ),
      RUNS,
    );
  });

  it('P7 never overwrites: frozen inputs, plan targets win, derived targets are pending', () => {
    fc.assert(
      fc.property(mixed, (input) => {
        const snapshot = copy(input);
        const frozen = deepFreeze(copy(input));
        const d = run(frozen);
        expect(frozen).toEqual(snapshot);
        expect(run(frozen)).toEqual(d);
        for (const t of DAY_TYPES) {
          const view = targetsSideBySide(frozen.content, d, t);
          const daily =
            t === 'training'
              ? (frozen.content.daily.training ?? frozen.content.daily.rest)
              : frozen.content.daily.rest;
          const pairs = [
            ...MACRO_KEYS.map((k) => [view.daily[k], daily[k]] as const),
            ...view.slots.flatMap((s) =>
              MACRO_KEYS.map(
                (k) => [s.macros[k], frozen.content.slots[s.slotIndex]?.targets?.[k]] as const,
              ),
            ),
          ];
          for (const [pair, stored] of pairs) {
            expect(pair.plan).toEqual(stored);
            if (stored) expect(effectiveTarget(pair)).toBe(pair.plan);
            if (pair.derived) {
              expect(pair.derived).toMatchObject({ source: 'derived', reviewStatus: 'pending' });
              expect(pair.derived.min).toBeLessThanOrEqual(pair.derived.max);
            }
          }
        }
      }),
      RUNS,
    );
  });

  it('P8 results, warnings and errors never carry plan or catalog text', () => {
    /** Same length, so bounded text stays valid: the first character becomes the marker. */
    const swap = (v: string) => `§${v.slice(1)}`;
    const TEXT = new Set(['name', 'food', 'measure', 'text', 'notes', 'method', 'foodId']);
    const mark = (v: unknown, key: string): unknown => {
      if (typeof v === 'string') return TEXT.has(key) ? swap(v) : v;
      if (Array.isArray(v)) return v.map((x) => mark(x, key));
      if (v && typeof v === 'object')
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mark(x, k)]));
      return v;
    };
    fc.assert(
      fc.property(mixed, (input) => {
        const content = mark(input.content, '') as PlanRulesContent;
        const foods: Food[] = input.foods.map((f) => ({
          ...f,
          id: swap(f.id),
          name: swap(f.name),
          aliases: ['§alias'],
        }));
        const valid = deriveTargets(content, foods);
        expect(valid.ok).toBe(true);
        const invalid = deriveTargets(markStrings(input.content, '§', true), foods);
        expect(invalid.ok).toBe(false);
        const badFood = deriveTargets(
          content,
          foods.map((f) => ({ ...f, nutrients: { ...f.nutrients, proteinG: -1 } })),
        );
        for (const r of [valid, invalid, badFood]) expect(JSON.stringify(r)).not.toContain('§');
      }),
      RUNS,
    );
  });

  it('P9 one plan fault fails closed with its path', () => {
    const faults: [string, (c: PlanRulesContent) => PlanRulesContent][] = [
      ['tolerance.pct', (c) => ({ ...c, tolerance: { pct: 0.5 } })],
      ['notes', (c) => ({ ...c, notes: 'a\u0000b' })],
      [
        'groups[0].name',
        (c) => ({ ...c, groups: c.groups.map((g, i) => (i === 0 ? { ...g, name: '‮abc' } : g)) }),
      ],
    ];
    fc.assert(
      fc.property(mixed, fc.constantFrom(...faults), (input, [path, inject]) => {
        const r = deriveTargets(inject(input.content), input.foods);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error).toBe('invalidPlan');
        expect(r).not.toHaveProperty('value');
        expect(r.issues?.map((i) => i.path)).toContain(path);
      }),
      RUNS,
    );
  });

  it('P9 one fault in a referenced food fails closed with its path', () => {
    const faults: [string, Partial<Record<keyof Nutrients, number | null>>][] = [
      ['proteinG', { proteinG: -1 }],
      ['energyKcal', { energyKcal: Number.NaN }],
      ['fibreG', { fibreG: null }],
      ['', { proteinG: 15, carbsG: 15, fatG: 15, fibreG: 15, waterG: 50 }],
    ];
    fc.assert(
      fc.property(allResolved, fc.constantFrom(...faults), (input, [key, patch]) => {
        const id = input.content.groups[0]?.equivalents[0]?.foodId;
        const i = input.foods.findIndex((f) => f.id === id);
        const foods = input.foods.map((f, j) =>
          j === i ? { ...f, nutrients: { ...f.nutrients, ...patch } } : f,
        );
        const r = deriveTargets(input.content, foods);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error).toBe('invalidFood');
        const path = `foods[${String(i)}].nutrients${key ? `.${key}` : ''}`;
        expect(r.issues?.map((x) => x.path)).toContain(path);
      }),
      RUNS,
    );
  });
});

describe('compose properties', () => {
  const groupArb = fc
    .tuple(
      fc
        .integer({ min: 1, max: 6 })
        .chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => foodArb(i)))),
      fc.array(
        fc.record({
          grams: fc.integer({ min: 1, max: 10000 }).map((g) => g / 10),
          pick: fc.nat(),
          resolved: fc.boolean(),
        }),
        { minLength: 1, maxLength: 6 },
      ),
    )
    .map(([foods, rows]) => ({
      foods,
      group: {
        equivalents: rows.map((r, i) => ({
          food: `e${String(i)}`,
          grams: r.grams,
          ...(r.resolved ? { foodId: `f-${String(r.pick % foods.length)}` } : {}),
        })),
      },
    }));

  it('P3 raising grams or a food value never lowers the profile', () => {
    fc.assert(
      fc.property(
        groupArb,
        fc.nat(),
        fc.integer({ min: 1, max: 500 }),
        fc.constantFrom(...MACRO_KEYS),
        ({ foods, group }, pick, delta, key) => {
          const before = groupPortionProfile(group, byId(foods));
          const j = pick % group.equivalents.length;
          const moreGrams = {
            equivalents: group.equivalents.map((e, i) =>
              i === j ? { ...e, grams: e.grams + delta } : e,
            ),
          };
          const f = pick % foods.length;
          const richer = foods.map((food, i) => {
            if (i !== f) return food;
            const n = food.nutrients[NUTRIENT[key]] ?? 0;
            return { ...food, nutrients: { ...food.nutrients, [NUTRIENT[key]]: n + delta / 10 } };
          });
          const g = groupPortionProfile(moreGrams, byId(foods));
          const v = groupPortionProfile(group, byId(richer));
          for (const k of MACRO_KEYS) expect(notBelow(g[k], before[k])).toBe(true);
          expect(notBelow(v[key], before[key])).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it('P3 adding a resolved equivalent never raises lo nor lowers hi', () => {
    fc.assert(
      fc.property(
        groupArb,
        fc.integer({ min: 1, max: 1000 }),
        fc.nat(),
        ({ foods, group }, grams, pick) => {
          const before = groupPortionProfile(group, byId(foods));
          const after = groupPortionProfile(
            {
              equivalents: [
                ...group.equivalents,
                { food: 'new', grams, foodId: `f-${String(pick % foods.length)}` },
              ],
            },
            byId(foods),
          );
          for (const k of MACRO_KEYS) {
            const b = before[k];
            const a = after[k];
            expect(a).not.toBeNull();
            if (b && a) {
              expect(a.lo).toBeLessThanOrEqual(b.lo);
              expect(a.hi).toBeGreaterThanOrEqual(b.hi);
            }
          }
        },
      ),
      RUNS,
    );
  });

  it('P4 scaling every grams by k scales every value by k', () => {
    fc.assert(
      fc.property(
        groupArb,
        fc.integer({ min: 1, max: 100 }).map((k) => k / 10),
        ({ foods, group }, k) => {
          const base = groupPortionProfile(group, byId(foods));
          const scaled = groupPortionProfile(
            { equivalents: group.equivalents.map((e) => ({ ...e, grams: e.grams * k })) },
            byId(foods),
          );
          for (const key of MACRO_KEYS)
            expect(sameValue(scaled[key], scaleValue(base[key], k))).toBe(true);
        },
      ),
      RUNS,
    );
  });
});
