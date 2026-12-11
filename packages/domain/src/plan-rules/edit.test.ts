import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_PLAN,
  deepFreeze,
  markStrings,
  planEditArb,
  validPlanArb,
} from '../../test/arbitraries/plan-rules';
import {
  APP_ESTIMATE_METHOD,
  EMPTY_PLAN,
  applyPlanEdit,
  toDraftDaily,
  toDraftGroup,
  toDraftRule,
  toDraftSlot,
  type PlanEdit,
} from './edit';
import { IMPORT_ESTIMATE_METHOD, labelTarget, type DraftMacroTargets } from './import';
import { MACRO_KEYS, type MacroTargets, type PlanRulesContent, type Target } from './types';
import { validatePlanRules } from './validate';

const runs = { numRuns: 200, seed: 2023 };

/** `list[i]`, failing the test when it is missing. */
function nth<T>(list: readonly T[], i: number): T {
  const x = list[i];
  if (x === undefined) throw new Error(`no item ${String(i)}`);
  return x;
}

function ok(r: ReturnType<typeof applyPlanEdit>): PlanRulesContent {
  if (!r.ok) throw new Error(`expected ok, got ${r.error} ${JSON.stringify(r.issues)}`);
  return r.value;
}

/** The plan with every kind of label, frozen, so edits can never mutate it. */
const PLAN: PlanRulesContent = deepFreeze({
  ...SYNTHETIC_PLAN,
  groups: SYNTHETIC_PLAN.groups.map((g, i) =>
    i === 0
      ? { ...g, equivalents: g.equivalents.map((e, j) => ({ ...e, foodId: `food-${String(j)}` })) }
      : g,
  ),
  daily: {
    ...SYNTHETIC_PLAN.daily,
    training: {
      kcal: {
        min: 2300,
        max: 2500,
        source: 'estimated',
        reviewStatus: 'pending',
        method: IMPORT_ESTIMATE_METHOD,
      },
    },
  },
});

/** Every part of `c` except the one an edit of `kind` (at `index`) names. */
function untouched(c: PlanRulesContent, e: PlanEdit): unknown[] {
  const items = (kind: 'slot' | 'group' | 'rule', list: readonly unknown[]) =>
    e.kind === kind ? list.filter((_, i) => i !== e.index) : list;
  return [
    ...items('slot', c.slots),
    ...items('group', c.groups),
    ...items('rule', c.rules),
    ...(e.kind === 'daily' ? [] : [c.daily]),
    ...(e.kind === 'general' ? [] : [c.tolerance, c.notes]),
  ];
}

function targetsOf(m: MacroTargets | undefined): [string, Target][] {
  return MACRO_KEYS.flatMap((k) => {
    const t = m?.[k];
    return t ? [[k, t] as [string, Target]] : [];
  });
}

describe('labelTarget (022a labelling, exported)', () => {
  it('labels unmarked targets dietitian and marked ones estimated with the method', () => {
    expect(labelTarget({ min: 1, max: 2 }, 'm')).toEqual({
      min: 1,
      max: 2,
      source: 'dietitian',
      reviewStatus: 'confirmedByDietitian',
    });
    expect(labelTarget({ min: 1, max: 2, estimated: true }, 'm')).toEqual({
      min: 1,
      max: 2,
      source: 'estimated',
      reviewStatus: 'pending',
      method: 'm',
    });
  });
});

describe('EMPTY_PLAN and projections (AC6)', () => {
  it('EMPTY_PLAN validates clean, with no warnings', () => {
    expect(EMPTY_PLAN).toEqual({ groups: [], slots: [], rules: [], daily: { rest: {} } });
    expect(validatePlanRules(EMPTY_PLAN)).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('AC6: marks every non-dietitian target (estimated and derived) as estimated and drops foodId', () => {
    const slot = toDraftSlot(nth(PLAN.slots, 1));
    // A derived target is never shown as a typed (dietitian) value.
    expect(slot.targets?.kcal).toEqual({ min: 550, max: 650, estimated: true });
    expect(toDraftDaily(PLAN.daily).training?.kcal).toEqual({
      min: 2300,
      max: 2500,
      estimated: true,
    });
    expect(toDraftDaily(PLAN.daily).rest.kcal).toEqual({ min: 1900, max: 2100 });
    // AC6 (amended, PR 99): a derived daily target is marked too, and re-applying it keeps `derived`.
    const derived = { min: 140, max: 160, source: 'derived', reviewStatus: 'pending' } as const;
    const withDerived = deepFreeze({
      ...PLAN,
      daily: { ...PLAN.daily, rest: { ...PLAN.daily.rest, proteinG: derived } },
    });
    const draft = toDraftDaily(withDerived.daily);
    expect(draft.rest.proteinG).toEqual({ min: 140, max: 160, estimated: true });
    const back = ok(applyPlanEdit(withDerived, { kind: 'daily', daily: draft }));
    expect(back.daily.rest.proteinG).toBe(derived);
    const group = toDraftGroup(nth(PLAN.groups, 0));
    expect(JSON.stringify(group)).not.toContain('foodId');
    expect(toDraftRule(nth(PLAN.rules, 0))).toEqual(PLAN.rules[0]);
  });

  it('E3: re-applying any projected item at its index gives the plan back', () => {
    fc.assert(
      fc.property(validPlanArb, fc.nat(), (c, n) => {
        deepFreeze(c);
        const edits: PlanEdit[] = [
          { kind: 'daily', daily: toDraftDaily(c.daily) },
          { kind: 'general', tolerancePct: c.tolerance?.pct ?? null, notes: c.notes ?? null },
        ];
        if (c.slots.length > 0) {
          const i = n % c.slots.length;
          edits.push({ kind: 'slot', index: i, item: toDraftSlot(nth(c.slots, i)) });
        }
        if (c.groups.length > 0) {
          const i = n % c.groups.length;
          edits.push({ kind: 'group', index: i, item: toDraftGroup(nth(c.groups, i)) });
        }
        if (c.rules.length > 0) {
          const i = n % c.rules.length;
          edits.push({ kind: 'rule', index: i, item: toDraftRule(nth(c.rules, i)) });
        }
        for (const e of edits) expect(ok(applyPlanEdit(c, e))).toEqual(c);
      }),
      runs,
    );
  });
});

describe('applyPlanEdit (AC3)', () => {
  it('replaces, appends and removes one item', () => {
    const lunch = toDraftSlot(nth(PLAN.slots, 1));
    const changed = ok(
      applyPlanEdit(PLAN, {
        kind: 'slot',
        index: 1,
        item: { ...lunch, exchanges: [{ groupId: 'cereais', portions: 3 }] },
      }),
    );
    expect(changed.slots[1]?.exchanges).toEqual([{ groupId: 'cereais', portions: 3 }]);
    expect(changed.slots).toHaveLength(PLAN.slots.length);

    const appended = ok(
      applyPlanEdit(PLAN, {
        kind: 'slot',
        index: null,
        item: { kind: 'supper', dayTypes: ['rest'], exchanges: [] },
      }),
    );
    expect(appended.slots).toHaveLength(PLAN.slots.length + 1);
    expect(appended.slots.at(-1)).toEqual({ kind: 'supper', dayTypes: ['rest'], exchanges: [] });

    const removed = ok(applyPlanEdit(PLAN, { kind: 'rule', index: 1, item: null }));
    expect(removed.rules).toEqual([PLAN.rules[0]]);
  });

  it('gives badIndex for out-of-range or non-integer indices and null+null', () => {
    const item = toDraftRule(nth(PLAN.rules, 0));
    for (const index of [-1, PLAN.rules.length, 0.5, Number.NaN])
      expect(applyPlanEdit(PLAN, { kind: 'rule', index, item })).toEqual({
        ok: false,
        error: 'badIndex',
      });
    expect(applyPlanEdit(PLAN, { kind: 'group', index: null, item: null })).toEqual({
      ok: false,
      error: 'badIndex',
    });
    expect(applyPlanEdit(EMPTY_PLAN, { kind: 'slot', index: 0, item: null })).toEqual({
      ok: false,
      error: 'badIndex',
    });
  });

  it('gives invalid with issues at content paths', () => {
    const lunch = toDraftSlot(nth(PLAN.slots, 1));
    const r = applyPlanEdit(PLAN, {
      kind: 'slot',
      index: 1,
      item: { ...lunch, exchanges: [{ groupId: 'cereais', portions: 0.3 }] },
    });
    expect(r).toEqual({
      ok: false,
      error: 'invalid',
      issues: [{ code: 'badStep', path: 'slots[1].exchanges[0].portions', params: { step: 0.25 } }],
    });
    // Removing a group still in use breaks the references to it.
    const gone = applyPlanEdit(PLAN, { kind: 'group', index: 2, item: null });
    expect(gone.ok).toBe(false);
    if (!gone.ok) expect(gone.issues?.map((i) => i.code)).toContain('unknownGroup');
    const tol = applyPlanEdit(PLAN, { kind: 'general', tolerancePct: 0.5, notes: null });
    expect(tol).toMatchObject({ ok: false, error: 'invalid' });
  });

  it('general and daily edits set and clear the scalars', () => {
    const g = ok(applyPlanEdit(PLAN, { kind: 'general', tolerancePct: null, notes: null }));
    expect('tolerance' in g || 'notes' in g).toBe(false);
    const g2 = ok(applyPlanEdit(PLAN, { kind: 'general', tolerancePct: 0.05, notes: 'Nova' }));
    expect(g2).toMatchObject({ tolerance: { pct: 0.05 }, notes: 'Nova' });
    const d = ok(applyPlanEdit(PLAN, { kind: 'daily', daily: { rest: {} } }));
    expect(d.daily).toEqual({ rest: {} });
  });
});

describe('labels on edit (AC5, ADR-037)', () => {
  const daily = (rest: DraftMacroTargets, training?: DraftMacroTargets): PlanEdit => ({
    kind: 'daily',
    daily: { rest, ...(training ? { training } : {}) },
  });

  it('keeps an untouched derived target and never promotes a changed one to dietitian', () => {
    const lunch = toDraftSlot(nth(PLAN.slots, 1));
    const kept = ok(applyPlanEdit(PLAN, { kind: 'slot', index: 1, item: lunch }));
    expect(kept.slots[1]?.targets?.kcal).toBe(PLAN.slots[1]?.targets?.kcal);
    const changed = ok(
      applyPlanEdit(PLAN, {
        kind: 'slot',
        index: 1,
        item: { ...lunch, targets: { kcal: { min: 550, max: 700, estimated: true } } },
      }),
    );
    expect(changed.slots[1]?.targets?.kcal).toEqual({
      min: 550,
      max: 700,
      source: 'estimated',
      reviewStatus: 'pending',
      method: APP_ESTIMATE_METHOD,
    });
  });

  it('keeps an untouched Claude estimate and relabels typed values', () => {
    const d = toDraftDaily(PLAN.daily);
    const next = ok(
      applyPlanEdit(PLAN, daily({ ...d.rest, kcal: { min: 1900, max: 2000 } }, d.training)),
    );
    expect(next.daily.training?.kcal).toBe(PLAN.daily.training?.kcal);
    expect(next.daily.training?.kcal?.method).toBe(IMPORT_ESTIMATE_METHOD);
    expect(next.daily.rest.proteinG).toBe(PLAN.daily.rest.proteinG);
    expect(next.daily.rest.kcal).toEqual({
      min: 1900,
      max: 2000,
      source: 'dietitian',
      reviewStatus: 'confirmedByDietitian',
    });
  });

  it('marks a ticked estimate app-entry, and a changed estimate loses claude-import', () => {
    const d = toDraftDaily(PLAN.daily);
    const next = ok(
      applyPlanEdit(
        PLAN,
        daily(
          { ...d.rest, fibreG: { min: 25, max: 30, estimated: true } },
          { kcal: { min: 2300, max: 2600, estimated: true } },
        ),
      ),
    );
    expect(next.daily.rest.fibreG).toEqual({
      min: 25,
      max: 30,
      source: 'estimated',
      reviewStatus: 'pending',
      method: APP_ESTIMATE_METHOD,
    });
    expect(next.daily.training?.kcal?.method).toBe(APP_ESTIMATE_METHOD);
    // Unticking the flag on an unchanged value makes it the dietitian's.
    const unticked = ok(applyPlanEdit(PLAN, daily(d.rest, { kcal: { min: 2300, max: 2500 } })));
    expect(unticked.daily.training?.kcal?.source).toBe('dietitian');
  });

  it('keeps foodId for unchanged food text and drops it for changed text', () => {
    const g = toDraftGroup(nth(PLAN.groups, 0));
    const next = ok(
      applyPlanEdit(PLAN, {
        kind: 'group',
        index: 0,
        item: {
          ...g,
          equivalents: [
            { ...nth(g.equivalents, 1), grams: 60 },
            { ...nth(g.equivalents, 0), food: 'Arroz integral' },
          ],
        },
      }),
    );
    expect(next.groups[0]?.equivalents).toEqual([
      { food: 'Pão de mistura', grams: 60, foodId: 'food-1' },
      { food: 'Arroz integral', grams: 110, measure: '4 colheres de sopa' },
    ]);
  });

  it('E2: unchanged targets are kept (===); changed ones are dietitian or app-entry, never derived', () => {
    fc.assert(
      fc.property(
        validPlanArb.chain((c) => fc.tuple(fc.constant(c), planEditArb(c))),
        ([c, e]) => {
          deepFreeze(c);
          const r = applyPlanEdit(c, e);
          if (!r.ok) return;
          const pairs: [
            MacroTargets | undefined,
            MacroTargets | undefined,
            DraftMacroTargets | undefined,
          ][] = [];
          if (e.kind === 'daily') {
            pairs.push([c.daily.rest, r.value.daily.rest, e.daily.rest]);
            pairs.push([c.daily.training, r.value.daily.training, e.daily.training]);
          }
          if (e.kind === 'slot' && e.item) {
            const i = e.index ?? r.value.slots.length - 1;
            const before = e.index === null ? undefined : c.slots[i]?.targets;
            pairs.push([before, r.value.slots[i]?.targets, e.item.targets]);
          }
          for (const [before, after, draft] of pairs)
            for (const [k, t] of targetsOf(after)) {
              const d = draft?.[k as keyof DraftMacroTargets];
              const b = before?.[k as keyof MacroTargets];
              expect([t.min, t.max]).toEqual([d?.min, d?.max]);
              const same =
                b !== undefined &&
                b.min === d?.min &&
                b.max === d.max &&
                (b.source !== 'dietitian') === (d.estimated === true);
              if (same) expect(t).toBe(b);
              else if (t.source === 'estimated') expect(t.method).toBe(APP_ESTIMATE_METHOD);
              else expect(t).toEqual(labelTarget({ min: t.min, max: t.max }, 'x'));
            }
        },
      ),
      runs,
    );
  });
});

describe('locality and validity (AC4, E1, E4, E5)', () => {
  it('E1: every part the edit does not name is the same object', () => {
    fc.assert(
      fc.property(
        validPlanArb.chain((c) => fc.tuple(fc.constant(c), planEditArb(c))),
        ([c, e]) => {
          deepFreeze(c);
          const r = applyPlanEdit(c, e);
          if (!r.ok) return;
          const next = untouched(r.value, e);
          const base = untouched(c, e);
          if (e.kind !== 'slot' && e.kind !== 'group' && e.kind !== 'rule') {
            next.forEach((x, i) => {
              expect(x).toBe(base[i]);
            });
            return;
          }
          // Item edits: append adds at the end, remove shifts the rest; both keep every other item.
          const list = { slot: 'slots', group: 'groups', rule: 'rules' } as const;
          const before = c[list[e.kind]] as readonly unknown[];
          const after = r.value[list[e.kind]] as readonly unknown[];
          const kept = before.filter((_, i) => i !== e.index);
          const others =
            e.index === null
              ? after.slice(0, -1)
              : e.item === null
                ? after
                : after.filter((_, i) => i !== e.index);
          expect(others).toHaveLength(kept.length);
          others.forEach((x, i) => {
            expect(x).toBe(kept[i]);
          });
          for (const k of ['slots', 'groups', 'rules'] as const)
            if (k !== list[e.kind]) expect(r.value[k]).toBe(c[k]);
          expect(r.value.daily).toBe(c.daily);
          expect(r.value.tolerance).toBe(c.tolerance);
          expect(r.value.notes).toBe(c.notes);
        },
      ),
      runs,
    );
  });

  it('E4: ok iff the result validates; a failure leaves the base unchanged; frozen inputs never throw', () => {
    fc.assert(
      fc.property(
        validPlanArb.chain((c) => fc.tuple(fc.constant(c), planEditArb(c))),
        ([c, e]) => {
          const before = JSON.stringify(c);
          deepFreeze(c);
          deepFreeze(e);
          const r = applyPlanEdit(c, e);
          expect(JSON.stringify(c)).toBe(before);
          if (r.ok) expect(validatePlanRules(r.value).ok).toBe(true);
          else if (r.error === 'invalid') expect(r.issues?.length).toBeGreaterThan(0);
          else expect(r.issues).toBeUndefined();
          // Determinism.
          expect(applyPlanEdit(c, e)).toEqual(r);
        },
      ),
      runs,
    );
  });

  it('E5: issues never carry plan text', () => {
    fc.assert(
      fc.property(
        validPlanArb.chain((c) => {
          const marked = markStrings(c, '§', false);
          return fc.tuple(fc.constant(marked), planEditArb(marked));
        }),
        ([c, e]) => {
          const r = applyPlanEdit(c, e);
          if (!r.ok) expect(JSON.stringify(r)).not.toContain('§');
        },
      ),
      runs,
    );
  });
});
