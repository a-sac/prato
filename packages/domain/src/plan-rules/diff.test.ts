import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_PLAN,
  deepFreeze,
  planEditArb,
  validPlanArb,
} from '../../test/arbitraries/plan-rules';
import { diffPlanRules, hasChanges, slotKey, type ItemDiff, type PlanDiff } from './diff';
import { applyPlanEdit, toDraftGroup, toDraftRule, toDraftSlot } from './edit';
import type { CountRule, PlanRulesContent } from './types';
import { DAY_TYPES, MACRO_KEYS, SLOT_ORDER } from './types';

const runs = { numRuns: 200, seed: 2024 };

/** `list[i]`, failing the test when it is missing. */
function nth<T>(list: readonly T[], i: number): T {
  const x = list[i];
  if (x === undefined) throw new Error(`no item ${String(i)}`);
  return x;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const PLAN: PlanRulesContent = deepFreeze(clone(SYNTHETIC_PLAN));

const keys = (items: readonly ItemDiff<unknown>[], kind?: string) =>
  items.filter((i) => kind === undefined || i.kind === kind).map((i) => i.key);

function sectionKeys(c: PlanRulesContent | null) {
  if (!c) return { slots: [], groups: [], rules: [], daily: [] };
  return {
    slots: c.slots.map(slotKey),
    groups: c.groups.map((g) => g.id),
    rules: c.rules.map((r) => r.id),
    daily: DAY_TYPES.flatMap((d) =>
      MACRO_KEYS.filter((k) => c.daily[d]?.[k] !== undefined).map((k) => `${d}.${k}`),
    ),
  };
}

const SECTIONS = ['slots', 'groups', 'rules', 'daily'] as const;

describe('diffPlanRules (AC1)', () => {
  it('reports changed leaves per section with before and after', () => {
    const next: PlanRulesContent = {
      ...PLAN,
      groups: [
        { ...nth(PLAN.groups, 0), equivalents: [{ food: 'Arroz cozido', grams: 150 }] },
        ...PLAN.groups.slice(1),
        { id: 'leite', name: 'Leite', equivalents: [{ food: 'Leite', grams: 200 }] },
      ],
      slots: [
        nth(PLAN.slots, 0),
        {
          ...nth(PLAN.slots, 1),
          kind: 'lunch',
          dayTypes: ['training', 'rest'],
          exchanges: [{ groupId: 'cereais', portions: 2.5 }],
          targets: {
            kcal: {
              min: 550,
              max: 650,
              source: 'dietitian',
              reviewStatus: 'confirmedByDietitian',
            },
          },
          notes: 'Nova',
        },
        nth(PLAN.slots, 2),
      ],
      rules: [{ ...(nth(PLAN.rules, 0) as CountRule), min: 2, text: 'Peixe 2x' }],
      daily: {
        rest: {
          ...PLAN.daily.rest,
          kcal: { min: 1900, max: 2000, source: 'dietitian', reviewStatus: 'confirmedByDietitian' },
        },
      },
      tolerance: { pct: 0.05 },
    };
    const d = diffPlanRules(PLAN, next);

    expect(d.groups).toEqual([
      {
        kind: 'changed',
        key: 'cereais',
        before: PLAN.groups[0],
        after: next.groups[0],
        fields: [
          {
            field: 'equivalent:Arroz cozido',
            before: { grams: 110, measure: '4 colheres de sopa' },
            after: { grams: 150, measure: null },
          },
          { field: 'equivalent:Pão de mistura', before: { grams: 50, measure: null }, after: null },
        ],
      },
      { kind: 'added', key: 'leite', after: next.groups[3] },
    ]);
    expect(d.unchanged.groups).toBe(2);

    const lunch = d.slots.find((s) => s.key === 'lunch:rest+training');
    expect(lunch?.kind).toBe('changed');
    if (lunch?.kind === 'changed')
      expect(lunch.fields.map((f) => f.field)).toEqual([
        'exchange:cereais',
        'exchange:proteina',
        'target:kcal',
        'notes',
      ]);
    if (lunch?.kind === 'changed')
      expect(lunch.fields[1]).toEqual({ field: 'exchange:proteina', before: 1, after: null });
    // Order: SLOT_ORDER for present slots, removed last.
    expect(keys(d.slots)).toEqual(['lunch:rest+training', 'dinner:rest+training']);
    expect(d.slots.at(-1)?.kind).toBe('removed');
    expect(d.unchanged.slots).toBe(2);

    expect(d.rules).toEqual([
      {
        kind: 'changed',
        key: 'peixe-semana',
        before: PLAN.rules[0],
        after: next.rules[0],
        fields: [
          { field: 'text', before: 'Peixe pelo menos 3 vezes por semana', after: 'Peixe 2x' },
          { field: 'min', before: 3, after: 2 },
        ],
      },
      { kind: 'removed', key: 'sem-fritos', before: PLAN.rules[1] },
    ]);

    expect(keys(d.daily, 'changed')).toEqual(['rest.kcal']);
    expect(keys(d.daily, 'removed')).toEqual(['training.kcal']);
    expect(d.unchanged.daily).toBe(3);
    expect(d.tolerance).toEqual({ before: 0.1, after: 0.05 });
    expect(d.notes).toBeNull();
    expect(hasChanges(d)).toBe(true);
  });

  it('treats tolerance as the effective pct and notes as a scalar', () => {
    const { groups, slots, daily, rules } = PLAN;
    const d = diffPlanRules(PLAN, { groups, slots, daily, rules });
    expect(d.tolerance).toBeNull(); // 0.1 is the default
    expect(d.notes).toEqual({ before: PLAN.notes, after: null });
  });

  it('a label-only change is a changed target', () => {
    const next = {
      ...PLAN,
      daily: {
        ...PLAN.daily,
        rest: {
          ...PLAN.daily.rest,
          fatG: {
            min: 60,
            max: 70,
            source: 'estimated' as const,
            reviewStatus: 'pending' as const,
            method: 'app-entry',
          },
        },
      },
    };
    expect(keys(diffPlanRules(PLAN, next).daily, 'changed')).toEqual(['rest.fatG']);
  });

  it('orders slots by SLOT_ORDER whatever their order in next', () => {
    const reversed = { ...PLAN, slots: [...PLAN.slots].reverse() };
    const d = diffPlanRules(null, reversed);
    const order = d.slots.map((s) => SLOT_ORDER.indexOf(s.key.split(':')[0] as never));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('labels duplicate keys apart instead of dropping items', () => {
    const dup = { ...PLAN, rules: [nth(PLAN.rules, 1), nth(PLAN.rules, 1)] };
    expect(keys(diffPlanRules(null, dup).rules)).toEqual(['sem-fritos', 'sem-fritos#2']);
  });
});

describe('diff invariants (AC2, D1–D3)', () => {
  it('D1: identity has no changes; null base adds everything; keys are the union', () => {
    fc.assert(
      fc.property(validPlanArb, validPlanArb, (a, b) => {
        const same = diffPlanRules(a, clone(a));
        expect(hasChanges(same)).toBe(false);
        for (const s of SECTIONS) expect(same[s]).toEqual([]);

        const fresh = diffPlanRules(null, b);
        const kb = sectionKeys(b);
        for (const s of SECTIONS) {
          expect(fresh[s].every((i) => i.kind === 'added')).toBe(true);
          expect(fresh[s]).toHaveLength(kb[s].length);
        }

        const d = diffPlanRules(a, b);
        const ka = sectionKeys(a);
        for (const s of SECTIONS) {
          const all: readonly ItemDiff<unknown>[] = d[s];
          const onlyB = kb[s].filter((k) => !ka[s].includes(k)).sort();
          const onlyA = ka[s].filter((k) => !kb[s].includes(k)).sort();
          expect(keys(all, 'added').sort()).toEqual(onlyB);
          expect(keys(all, 'removed').sort()).toEqual(onlyA);
          const both = ka[s].filter((k) => kb[s].includes(k));
          expect(keys(all, 'changed').length + d.unchanged[s]).toBe(both.length);
          // Removed items come last.
          const firstRemoved = all.findIndex((i) => i.kind === 'removed');
          if (firstRemoved >= 0)
            expect(all.slice(firstRemoved).every((i) => i.kind === 'removed')).toBe(true);
        }
      }),
      runs,
    );
  });

  it('D2: deterministic, and frozen inputs never throw', () => {
    fc.assert(
      fc.property(validPlanArb, validPlanArb, (a, b) => {
        const first: PlanDiff = diffPlanRules(a, b);
        deepFreeze(a);
        deepFreeze(b);
        expect(diffPlanRules(a, b)).toEqual(first);
      }),
      runs,
    );
  });

  it('D3: diff(a, apply(a, e)) changes only the part e names', () => {
    fc.assert(
      fc.property(
        validPlanArb.chain((c) => fc.tuple(fc.constant(c), planEditArb(c))),
        ([c, e]) => {
          const r = applyPlanEdit(c, e);
          if (!r.ok) return;
          const d = diffPlanRules(c, r.value);
          const named = { slot: 'slots', group: 'groups', rule: 'rules', daily: 'daily' } as const;
          for (const s of SECTIONS)
            if (e.kind === 'general' || named[e.kind] !== s) expect(d[s]).toEqual([]);
          if (e.kind !== 'general') {
            expect(d.tolerance).toBeNull();
            expect(d.notes).toBeNull();
          }
          if (e.kind === 'slot' || e.kind === 'group' || e.kind === 'rule') {
            // At most the old and the new key of the one edited item.
            expect(d[named[e.kind]].length).toBeLessThanOrEqual(2);
          }
        },
      ),
      runs,
    );
  });

  it('projections re-applied give an empty diff', () => {
    const e = applyPlanEdit(PLAN, {
      kind: 'slot',
      index: 1,
      item: toDraftSlot(nth(PLAN.slots, 1)),
    });
    const g = applyPlanEdit(PLAN, {
      kind: 'group',
      index: 0,
      item: toDraftGroup(nth(PLAN.groups, 0)),
    });
    const r = applyPlanEdit(PLAN, {
      kind: 'rule',
      index: 0,
      item: toDraftRule(nth(PLAN.rules, 0)),
    });
    for (const x of [e, g, r])
      if (x.ok) expect(hasChanges(diffPlanRules(PLAN, x.value))).toBe(false);
  });
});
