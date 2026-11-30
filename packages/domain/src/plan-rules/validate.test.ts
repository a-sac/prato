import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  SYNTHETIC_PLAN,
  deepFreeze,
  markStrings,
  unsafeCodePointArb,
  validPlanArb,
} from '../../test/arbitraries/plan-rules';
import { isPlainText } from '../text';
import { at, copy, del, push, set, type Doc } from '../../test/paths';
import type { PlanRulesContent } from './types';
import { PLAN_ISSUE_CODES, validatePlanRules, type PlanIssueCode } from './validate';

const runs = { numRuns: 200, seed: 2020 };
const clone = (c: PlanRulesContent): Doc => copy(c) as unknown as Doc;
const check = (c: Doc) => validatePlanRules(c);

const t = (min: number, max: number, source = 'dietitian') => ({
  min,
  max,
  source,
  reviewStatus: 'pending',
});
const many = <T>(n: number, f: (i: string) => T): T[] =>
  Array.from({ length: n }, (_, i) => f(String(i)));

/** A fault edits a fresh copy of the synthetic plan; it expects exactly that code at that path. */
type Fault = [name: string, edit: (c: Doc) => Doc, code: PlanIssueCode, path: string];
const faults: Fault[] = [
  [
    'NaN grams',
    (c) => set(c, 'groups[0].equivalents[1].grams', NaN),
    'notFinite',
    'groups[0].equivalents[1].grams',
  ],
  [
    'Inf portions',
    (c) => set(c, 'slots[1].exchanges[0].portions', Infinity),
    'notFinite',
    'slots[1].exchanges[0].portions',
  ],
  [
    '-Inf kcal',
    (c) => set(c, 'daily.rest.kcal.min', -Infinity),
    'notFinite',
    'daily.rest.kcal.min',
  ],
  [
    'zero grams',
    (c) => set(c, 'groups[0].equivalents[0].grams', 0),
    'outOfBounds',
    'groups[0].equivalents[0].grams',
  ],
  [
    'grams > 1000',
    (c) => set(c, 'groups[1].equivalents[0].grams', 1000.5),
    'outOfBounds',
    'groups[1].equivalents[0].grams',
  ],
  [
    'zero portions',
    (c) => set(c, 'slots[0].exchanges[0].portions', 0),
    'outOfBounds',
    'slots[0].exchanges[0].portions',
  ],
  [
    'portions > 20',
    (c) => set(c, 'slots[1].exchanges[0].portions', 20.25),
    'outOfBounds',
    'slots[1].exchanges[0].portions',
  ],
  [
    'portions step',
    (c) => set(c, 'slots[1].exchanges[0].portions', 1.3),
    'badStep',
    'slots[1].exchanges[0].portions',
  ],
  [
    'kcal < 800',
    (c) => set(c, 'daily.rest.kcal', t(700, 2100)),
    'outOfBounds',
    'daily.rest.kcal.min',
  ],
  [
    'kcal > 6000',
    (c) => set(c, 'daily.training.kcal', t(2000, 6001)),
    'outOfBounds',
    'daily.training.kcal.max',
  ],
  [
    'protein > 400',
    (c) => set(c, 'daily.rest.proteinG', t(120, 401)),
    'outOfBounds',
    'daily.rest.proteinG.max',
  ],
  [
    'negative fat',
    (c) => set(c, 'daily.rest.fatG', t(-1, 70)),
    'outOfBounds',
    'daily.rest.fatG.min',
  ],
  [
    'slot kcal > 2500',
    (c) => set(c, 'slots[1].targets.kcal', t(500, 2501)),
    'outOfBounds',
    'slots[1].targets.kcal.max',
  ],
  ['pct > 0.25', (c) => set(c, 'tolerance.pct', 0.26), 'outOfBounds', 'tolerance.pct'],
  ['pct < 0', (c) => set(c, 'tolerance.pct', -0.01), 'outOfBounds', 'tolerance.pct'],
  ['count > 70/week', (c) => set(c, 'rules[0].min', 71), 'outOfBounds', 'rules[0].min'],
  [
    'count > 20/day',
    (c) => set(set(c, 'rules[0].per', 'day'), 'rules[0].min', 21),
    'outOfBounds',
    'rules[0].min',
  ],
  ['count not integer', (c) => set(c, 'rules[0].min', 2.5), 'badStep', 'rules[0].min'],
  [
    'unknown group',
    (c) => set(c, 'slots[2].exchanges[0].groupId', 'nope'),
    'unknownGroup',
    'slots[2].exchanges[0].groupId',
  ],
  [
    'rule unknown group',
    (c) => set(c, 'rules[0].subject.id', 'nope'),
    'unknownGroup',
    'rules[0].subject.id',
  ],
  [
    'duplicate group id',
    (c) => push(c, 'groups', { id: 'fruta', name: 'X', equivalents: [{ food: 'Y', grams: 1 }] }),
    'duplicateId',
    'groups[3].id',
  ],
  ['duplicate rule id', (c) => set(c, 'rules[1].id', 'peixe-semana'), 'duplicateId', 'rules[1].id'],
  [
    'duplicate slot group',
    (c) => set(c, 'slots[1].exchanges[1].groupId', 'cereais'),
    'duplicateId',
    'slots[1].exchanges[1].groupId',
  ],
  [
    'empty group',
    (c) => set(c, 'groups[1].equivalents', []),
    'emptyGroup',
    'groups[1].equivalents',
  ],
  [
    'duplicate food',
    (c) => set(c, 'groups[0].equivalents[1].food', ' arroz COZIDO '),
    'duplicateFood',
    'groups[0].equivalents[1].food',
  ],
  [
    'slot clash',
    (c) => push(c, 'slots', { kind: 'lunch', dayTypes: ['training'], exchanges: [] }),
    'slotClash',
    'slots[4]',
  ],
  ['empty dayTypes', (c) => set(c, 'slots[0].dayTypes', []), 'emptyDayTypes', 'slots[0].dayTypes'],
  ['rule no bound', (c) => del(c, 'rules[0].min'), 'ruleNoBound', 'rules[0]'],
  ['rule min > max', (c) => set(c, 'rules[0].max', 2), 'minAboveMax', 'rules[0]'],
  [
    'target min > max',
    (c) => set(c, 'daily.rest.proteinG', t(150, 140)),
    'minAboveMax',
    'daily.rest.proteinG',
  ],
  [
    'too many groups',
    (c) =>
      push(
        c,
        'groups',
        ...many(18, (i) => ({ id: `x-${i}`, name: 'X', equivalents: [{ food: 'Y', grams: 1 }] })),
      ),
    'tooMany',
    'groups',
  ],
  [
    'too many equivalents',
    (c) =>
      set(
        c,
        'groups[2].equivalents',
        many(61, (i) => ({ food: `F${i}`, grams: 1 })),
      ),
    'tooMany',
    'groups[2].equivalents',
  ],
  [
    'too many slots',
    (c) =>
      push(c, 'slots', ...many(9, () => ({ kind: 'supper', dayTypes: ['rest'], exchanges: [] }))),
    'tooMany',
    'slots',
  ],
  [
    'too many rules',
    (c) => push(c, 'rules', ...many(39, (i) => ({ kind: 'note', id: `n-${i}`, text: 'T' }))),
    'tooMany',
    'rules',
  ],
  ['long name', (c) => set(c, 'groups[0].name', 'a'.repeat(81)), 'tooLong', 'groups[0].name'],
  [
    'long food',
    (c) => set(c, 'groups[0].equivalents[0].food', 'a'.repeat(81)),
    'tooLong',
    'groups[0].equivalents[0].food',
  ],
  [
    'long measure',
    (c) => set(c, 'groups[0].equivalents[0].measure', 'a'.repeat(81)),
    'tooLong',
    'groups[0].equivalents[0].measure',
  ],
  ['long rule text', (c) => set(c, 'rules[1].text', 'a'.repeat(201)), 'tooLong', 'rules[1].text'],
  ['long notes', (c) => set(c, 'notes', 'a'.repeat(501)), 'tooLong', 'notes'],
  [
    'long slot notes',
    (c) => set(c, 'slots[0].notes', 'a'.repeat(501)),
    'tooLong',
    'slots[0].notes',
  ],
  ['blank name', (c) => set(c, 'groups[1].name', '   '), 'blank', 'groups[1].name'],
  [
    'blank food',
    (c) => set(c, 'groups[1].equivalents[0].food', ''),
    'blank',
    'groups[1].equivalents[0].food',
  ],
  ['blank rule text', (c) => set(c, 'rules[1].text', ' '), 'blank', 'rules[1].text'],
  [
    'bad group slug',
    (c) => set(set(c, 'groups[1].id', 'Fruta'), 'slots[2].exchanges[0].groupId', 'Fruta'),
    'badSlug',
    'groups[1].id',
  ],
  ['bad rule slug', (c) => set(c, 'rules[1].id', 'a'.repeat(41)), 'badSlug', 'rules[1].id'],
  [
    'bad tag slug',
    (c) => set(c, 'rules[0].subject', { type: 'tag', id: 'x y' }),
    'badSlug',
    'rules[0].subject.id',
  ],
  [
    'too many dayTypes',
    (c) => set(c, 'slots[0].dayTypes', ['rest', 'training', 'rest']),
    'tooMany',
    'slots[0].dayTypes',
  ],
  // malformed containers (model JSON cast through unknown): badShape at the path, no throw
  ['slots not an array', (c) => set(c, 'slots', {}), 'badShape', 'slots'],
  ['missing rules', (c) => del(c, 'rules'), 'badShape', 'rules'],
  ['missing daily', (c) => del(c, 'daily'), 'badShape', 'daily'],
  ['missing daily.rest', (c) => del(c, 'daily.rest'), 'badShape', 'daily.rest'],
  [
    'daily.training not an object',
    (c) => set(c, 'daily.training', 5),
    'badShape',
    'daily.training',
  ],
  ['target not an object', (c) => set(c, 'daily.rest.kcal', null), 'badShape', 'daily.rest.kcal'],
  [
    'slot targets not an object',
    (c) => set(c, 'slots[0].targets', []),
    'badShape',
    'slots[0].targets',
  ],
  ['tolerance not an object', (c) => set(c, 'tolerance', 0.1), 'badShape', 'tolerance'],
  [
    'missing equivalents',
    (c) => del(c, 'groups[2].equivalents'),
    'badShape',
    'groups[2].equivalents',
  ],
  [
    'equivalent not an object',
    (c) => set(c, 'groups[0].equivalents[1]', null),
    'badShape',
    'groups[0].equivalents[1]',
  ],
  ['slot not an object', (c) => set(c, 'slots[3]', null), 'badShape', 'slots[3]'],
  ['missing dayTypes', (c) => del(c, 'slots[0].dayTypes'), 'badShape', 'slots[0].dayTypes'],
  ['missing exchanges', (c) => del(c, 'slots[0].exchanges'), 'badShape', 'slots[0].exchanges'],
  [
    'exchange not an object',
    (c) => set(c, 'slots[1].exchanges[0]', 1),
    'badShape',
    'slots[1].exchanges[0]',
  ],
  [
    'groupId not a string',
    (c) => set(c, 'slots[1].exchanges[0].groupId', 5),
    'unknownGroup',
    'slots[1].exchanges[0].groupId',
  ],
  [
    'subject id not a string',
    (c) => del(c, 'rules[0].subject.id'),
    'unknownGroup',
    'rules[0].subject.id',
  ],
  ['rule not an object', (c) => set(c, 'rules[1]', []), 'badShape', 'rules[1]'],
  ['count rule without subject', (c) => del(c, 'rules[0].subject'), 'badShape', 'rules[0].subject'],
  [
    'estimate point',
    (c) => set(c, 'daily.training.kcal', t(2400, 2400, 'estimated')),
    'estimateNotRange',
    'daily.training.kcal',
  ],
];

describe('validatePlanRules', () => {
  it('accepts the synthetic plan with no errors or warnings', () => {
    expect(validatePlanRules(SYNTHETIC_PLAN)).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('P1: any content within PLAN_BOUNDS is valid (AC1)', () => {
    fc.assert(
      fc.property(validPlanArb, (c) => {
        const r = validatePlanRules(c);
        expect(r.errors).toEqual([]);
        expect(r.ok).toBe(true);
      }),
      runs,
    );
  });

  it.each(faults)('fault: %s → its code at its path (AC2-AC5)', (_n, edit, code, path) => {
    const c = clone(SYNTHETIC_PLAN);
    edit(c);
    const r = check(c);
    expect(r.ok).toBe(false);
    expect(r.errors).toContainEqual(expect.objectContaining({ code, path }));
    if (code !== 'tooMany') expect(r.errors.map((e) => e.code)).toEqual([code]);
    expect(PLAN_ISSUE_CODES).toContain(code);
  });

  it('P2: a fault injected into any valid plan is reported, and nothing else', () => {
    const simple = faults.filter(([n]) =>
      [
        'NaN grams',
        'zero grams',
        'long name',
        'blank food',
        'empty group',
        'bad group slug',
      ].includes(n),
    );
    const plan = fc.tuple(validPlanArb, fc.constantFrom(...simple), fc.nat());
    fc.assert(
      fc.property(plan, ([base, [, , code], gi]) => {
        const c = clone(base);
        const g = `groups[${String(gi % base.groups.length)}]`;
        const edits: Partial<Record<PlanIssueCode, [string, unknown]>> = {
          notFinite: [`${g}.equivalents[0].grams`, NaN],
          outOfBounds: [`${g}.equivalents[0].grams`, 0],
          tooLong: [`${g}.name`, 'a'.repeat(81)],
          blank: [`${g}.equivalents[0].food`, ' '],
          emptyGroup: [`${g}.equivalents`, []],
          badSlug: [`${g}.id`, 'Bad'],
        };
        const [path, v] = edits[code] ?? ['', 0];
        set(c, path, v);
        // a renamed group must keep its references valid
        if (code === 'badSlug') rename(c, `g-${String(gi % base.groups.length)}`, 'Bad');
        const r = check(c);
        expect(r.ok).toBe(false);
        expect(r.errors).toEqual([expect.objectContaining({ code, path })]);
      }),
      runs,
    );
  });

  it('is total over unknown: non-object content is badShape at the root, never a throw', () => {
    for (const v of [undefined, null, 0, 'plan', [], [SYNTHETIC_PLAN]])
      expect(validatePlanRules(v)).toEqual({
        ok: false,
        errors: [{ code: 'badShape', path: '' }],
        warnings: [],
      });
    expect(validatePlanRules({})).toEqual({
      ok: false,
      errors: ['groups', 'slots', 'daily', 'rules'].map((path) => ({ code: 'badShape', path })),
      warnings: [],
    });
    expect(() =>
      validatePlanRules({ slots: [{ kind: 'lunch' }], rules: [{ kind: 'count' }] }),
    ).not.toThrow();
  });

  it('never coerces unvalidated values: objects without a callable toString are badShape', () => {
    const poison = JSON.parse('{"toString":1}') as unknown;
    const c = clone(SYNTHETIC_PLAN);
    set(c, 'slots[0].kind', poison);
    set(c, 'slots[1].dayTypes', [poison]);
    expect(() => check(c)).not.toThrow();
    expect(check(c).errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      'badShape@slots[0].kind',
      'badShape@slots[1].dayTypes[0]',
    ]);
  });

  it('P5: total over arbitrary JSON and values: never throws', () => {
    const anyPlan = fc.oneof(
      fc.jsonValue(),
      fc.anything(),
      fc.record({
        groups: fc.anything(),
        slots: fc.array(
          fc.record(
            { kind: fc.anything(), dayTypes: fc.array(fc.anything()) },
            { requiredKeys: [] },
          ),
        ),
        daily: fc.anything(),
        rules: fc.array(fc.anything()),
      }),
    );
    fc.assert(
      fc.property(anyPlan, (v) => {
        expect(() => validatePlanRules(v)).not.toThrow();
      }),
      runs,
    );
  });

  it('rejects unknown keys at the root and in nested objects, without echoing them', () => {
    const c = clone(SYNTHETIC_PLAN);
    set(c, 'instructions', 'x'.repeat(10_000));
    set(c, 'slots[0].x', { y: 1 });
    set(c, 'groups[0].equivalents[0].kcal', 120);
    set(c, 'daily.rest.kcal.note', 'n');
    set(c, 'daily.rest.sugarG', 1);
    set(c, 'rules[0].extra', true);
    const r = check(c);
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      'unknownKey@',
      'unknownKey@groups[0].equivalents[0]',
      'unknownKey@slots[0]',
      'unknownKey@daily.rest',
      'unknownKey@daily.rest.kcal',
      'unknownKey@rules[0]',
    ]);
    expect(JSON.stringify(r)).not.toMatch(/instructions|sugarG|extra/);
  });

  it('a note rule may not carry count-rule keys', () => {
    const c = clone(SYNTHETIC_PLAN);
    const i = (c.rules as Doc[]).findIndex((x) => x.kind === 'note');
    set(c, `rules[${String(i)}].per`, 'day');
    expect(check(c).errors).toEqual([{ code: 'unknownKey', path: `rules[${String(i)}]` }]);
  });

  it('a malformed groups container is badShape; only dangling references follow', () => {
    for (const edit of [(c: Doc) => del(c, 'groups'), (c: Doc) => set(c, 'groups[2]', 'x')]) {
      const r = check(edit(clone(SYNTHETIC_PLAN)));
      expect(r.errors[0]?.code).toBe('badShape');
      expect(new Set(r.errors.slice(1).map((e) => e.code))).toEqual(new Set(['unknownGroup']));
    }
  });

  it('caps dayTypes so a huge list yields a bounded issue list (ADR-026)', () => {
    const c = clone(SYNTHETIC_PLAN);
    set(
      c,
      'slots[0].dayTypes',
      many(5000, () => 'holiday'),
    );
    const r = check(c);
    expect(r.errors).toContainEqual({
      code: 'tooMany',
      path: 'slots[0].dayTypes',
      params: { max: 2 },
    });
    // tooMany, one badShape per kept entry, and their slotClash: bounded, whatever the length
    expect(r.errors).toHaveLength(4);
  });

  it('accepts decimal multiples of 0.25 (epsilon)', () => {
    const c = clone(SYNTHETIC_PLAN);
    set(c, 'slots[0].exchanges[0].portions', 0.1 + 0.2 + 0.45); // 0.75 with float error
    expect(check(c).ok).toBe(true);
  });

  it('rejects unknown enum values as badShape', () => {
    const c = clone(SYNTHETIC_PLAN);
    set(c, 'slots[0].kind', 'brunch');
    set(c, 'slots[0].dayTypes', ['holiday']);
    set(c, 'daily.rest.kcal.source', 'guess');
    set(c, 'daily.rest.kcal.reviewStatus', 'maybe');
    set(c, 'rules[0].per', 'month');
    set(c, 'rules[0].subject.type', 'food');
    set(c, 'rules[1].kind', 'other');
    set(c, 'groups[0].equivalents[0].grams', '110');
    set(c, 'groups[0].equivalents[1].food', 7);
    expect(check(c).errors.map((e) => `${e.code}@${e.path}`)).toEqual([
      'badShape@groups[0].equivalents[0].grams',
      'badShape@groups[0].equivalents[1].food',
      'badShape@slots[0].kind',
      'badShape@slots[0].dayTypes[0]',
      'badShape@daily.rest.kcal.source',
      'badShape@daily.rest.kcal.reviewStatus',
      'badShape@rules[0].subject.type',
      'badShape@rules[0].per',
      'badShape@rules[1].kind',
    ]);
  });

  describe('warnings never block (AC6)', () => {
    it('lowDailyEnergy for kcal in [800, 1200)', () => {
      const c = clone(SYNTHETIC_PLAN);
      set(c, 'daily.rest', { kcal: t(800, 1300) });
      const r = check(c);
      expect(r.ok).toBe(true);
      expect(r.warnings).toEqual([
        { code: 'lowDailyEnergy', path: 'daily.rest.kcal', params: { min: 1200 } },
      ]);
      set(c, 'daily.rest', { kcal: t(1200, 1300) });
      expect(check(c).warnings).toEqual([]);
    });

    it('macroEnergyMismatch above 15% only, relative to the kcal midpoint', () => {
      const c = clone(SYNTHETIC_PLAN);
      // Atwater of midpoints: 4·100 + 4·carbs + 9·80 + 2·40 = 1200 + 4·carbs; kcal midpoint 2000.
      const withCarbs = (lo: number, hi: number) => {
        set(c, 'daily.rest', {
          kcal: t(1900, 2100),
          proteinG: t(100, 100),
          carbsG: t(lo, hi),
          fatG: t(80, 80),
          fibreG: t(30, 50),
        });
        return check(c);
      };
      expect(withCarbs(150, 250).warnings).toEqual([]); // 2000
      expect(withCarbs(275, 275).warnings).toEqual([]); // 2300: exactly +15%
      expect(withCarbs(125, 125).warnings).toEqual([]); // 1700: exactly −15%
      const r = withCarbs(276, 276); // 2304
      expect(r.ok).toBe(true);
      expect(r.warnings).toEqual([{ code: 'macroEnergyMismatch', path: 'daily.rest' }]);
      expect(withCarbs(124, 124).warnings).toHaveLength(1);
    });

    it('macroEnergyMismatch needs kcal, protein, carbs and fat; checks slots too', () => {
      const c = clone(SYNTHETIC_PLAN);
      set(c, 'slots[0].targets', { kcal: t(500, 500), proteinG: t(0, 0), carbsG: t(0, 0) });
      expect(check(c).warnings).toEqual([]);
      set(c, 'slots[0].targets.fatG', t(0, 0));
      expect(check(c).warnings).toEqual([
        { code: 'macroEnergyMismatch', path: 'slots[0].targets' },
      ]);
    });
  });

  it('P3: deep-frozen input never throws; results are deterministic', () => {
    fc.assert(
      fc.property(validPlanArb, fc.boolean(), (base, broken) => {
        const c = clone(base);
        if (broken) set(c, 'groups[0].equivalents[0].grams', NaN);
        const snap = copy(c);
        deepFreeze(c);
        const a = check(c);
        expect(check(c)).toEqual(a);
        expect(c).toEqual(snap);
      }),
      runs,
    );
  });

  it('P4: issues never carry plan text', () => {
    fc.assert(
      fc.property(validPlanArb, fc.boolean(), (base, ids) => {
        const c = markStrings(base, '§', ids) as unknown as Doc;
        expect(JSON.stringify(check(c))).not.toContain('§');
        set(c, 'groups[0].name', `§${'x'.repeat(90)}`);
        push(c, 'rules', { kind: 'note', id: '§bad', text: '§ ' });
        const r = check(c);
        expect(r.ok).toBe(false);
        expect(JSON.stringify(r)).not.toContain('§');
      }),
      runs,
    );
  });
});

/** Every free-text path class of AC8, on the synthetic plan; `lines` marks multi-line fields. */
const TEXT_PATHS: readonly [path: string, lines: boolean][] = [
  ['groups[0].name', false],
  ['groups[0].equivalents[0].food', false],
  ['groups[0].equivalents[0].measure', false],
  ['groups[0].equivalents[1].foodId', false],
  ['slots[0].notes', true],
  ['rules[0].text', false],
  ['rules[1].text', false],
  ['notes', true],
  ['daily.training.kcal.method', false],
  ['slots[1].targets.kcal.method', false],
];

/** Every string leaf of a document, with its path and the key that holds it. */
function stringLeaves(v: unknown, path = '', key = ''): [path: string, key: string, s: string][] {
  if (typeof v === 'string') return [[path, key, v]];
  if (Array.isArray(v)) return v.flatMap((x, i) => stringLeaves(x, `${path}[${String(i)}]`, key));
  if (v && typeof v === 'object')
    return Object.entries(v).flatMap(([k, x]) => stringLeaves(x, path ? `${path}.${k}` : k, k));
  return [];
}

const insert = (s: string, u: string, where: number) => {
  const i = Math.min(where, s.length);
  return `${s.slice(0, i)}${u}${s.slice(i)}`;
};

describe('plain text (AC8-AC9)', () => {
  it('T1: an unsafe code point in any free-text field is exactly one badText there', () => {
    const arb = fc.tuple(
      fc.constantFrom(...TEXT_PATHS),
      unsafeCodePointArb,
      fc.constantFrom(0, 3, 99),
    );
    fc.assert(
      fc.property(arb, ([[path, lines], u, where]) => {
        fc.pre(!(lines && u === '\n'));
        const c = clone(SYNTHETIC_PLAN);
        set(c, path, insert('§Texto', u, where));
        const r = check(c);
        expect(r.ok).toBe(false);
        expect(r.errors).toEqual([{ code: 'badText', path }]);
        expect(JSON.stringify(r)).not.toContain('§');
      }),
      runs,
    );
  });

  it('T2: an unsafe code point in any string leaf of a valid plan is never ok', () => {
    const arb = validPlanArb.chain((p) =>
      fc.tuple(fc.constant(p), fc.constantFrom(...stringLeaves(p)), unsafeCodePointArb, fc.nat()),
    );
    fc.assert(
      fc.property(arb, ([p, [path, key, s], u, where]) => {
        fc.pre(!(key === 'notes' && u === '\n'));
        const c = clone(p);
        set(c, path, insert(s, u, where % (s.length + 1)));
        expect(check(c).ok).toBe(false);
      }),
      runs,
    );
  });

  it('T3: accents, ordinals, fractions, NBSP, emoji and LF in notes stay valid', () => {
    const pool = ['ação', 'Pão de centeio', '½ chávena', '1.ª colher', 'sem\u00A0glúten', '🍽️'];
    const TEXT = new Set(['name', 'measure', 'text', 'method', 'foodId']);
    const arb = fc.tuple(validPlanArb, fc.constantFrom(...pool));
    fc.assert(
      fc.property(arb, ([base, word]) => {
        const go = (v: unknown, key: string): unknown => {
          if (typeof v === 'string') {
            if (TEXT.has(key)) return word;
            if (key === 'food') return `${word} ${v}`;
            if (key === 'notes') return `${word}\n${word}\n`;
            return v;
          }
          if (Array.isArray(v)) return v.map((x) => go(x, key));
          if (v && typeof v === 'object')
            return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x, k)]));
          return v;
        };
        const c = go(base, '') as Doc;
        const r = check(c);
        expect(r.errors).toEqual([]);
        // AC9 closure: every string of ok content is plain text (LF only in notes).
        for (const [, key, s] of stringLeaves(c))
          expect(isPlainText(s, { lineBreaks: key === 'notes' })).toBe(true);
      }),
      runs,
    );
  });

  it('AC9: every string of any ok content is plain text', () => {
    fc.assert(
      fc.property(validPlanArb, (c) => {
        expect(check(c as unknown as Doc).ok).toBe(true);
        for (const [, key, s] of stringLeaves(c))
          expect(isPlainText(s, { lineBreaks: key === 'notes' })).toBe(true);
      }),
      runs,
    );
  });

  it('badText comes before blank and tooLong; blank stays for spaces', () => {
    const one = (path: string, v: string) => check(set(clone(SYNTHETIC_PLAN), path, v)).errors;
    expect(one('groups[0].name', '\t')).toEqual([{ code: 'badText', path: 'groups[0].name' }]);
    expect(one('groups[0].name', `${'a'.repeat(80)}\n`)).toEqual([
      { code: 'badText', path: 'groups[0].name' },
    ]);
    expect(one('groups[0].name', '   ')).toEqual([{ code: 'blank', path: 'groups[0].name' }]);
  });

  it('a zero-width space no longer bypasses duplicateFood: it is badText', () => {
    const c = clone(SYNTHETIC_PLAN);
    set(c, 'groups[0].equivalents[0].food', 'Arroz');
    set(c, 'groups[0].equivalents[1].food', 'Arro\u200Bz');
    expect(check(c).errors).toEqual([{ code: 'badText', path: 'groups[0].equivalents[1].food' }]);
  });

  it('notes may hold LF line breaks; CR, CRLF and LF elsewhere are badText', () => {
    const one = (path: string, v: string) => check(set(clone(SYNTHETIC_PLAN), path, v)).errors;
    expect(one('notes', 'Linha 1\nLinha 2')).toEqual([]);
    expect(one('slots[0].notes', 'Linha 1\nLinha 2')).toEqual([]);
    expect(one('notes', 'Linha 1\r\nLinha 2')).toEqual([{ code: 'badText', path: 'notes' }]);
    expect(one('slots[0].notes', 'a\rb')).toEqual([{ code: 'badText', path: 'slots[0].notes' }]);
    expect(one('rules[1].text', 'a\nb')).toEqual([{ code: 'badText', path: 'rules[1].text' }]);
  });
});

/** Renames a group id everywhere it is referenced (slots and rules). */
function rename(c: Doc, from: string, to: string): void {
  const slots = at(c, 'slots') as { exchanges: { groupId: string }[] }[];
  for (const s of slots) for (const e of s.exchanges) if (e.groupId === from) e.groupId = to;
  const rules = at(c, 'rules') as { subject?: { type: string; id: string } }[];
  for (const r of rules)
    if (r.subject?.type === 'group' && r.subject.id === from) r.subject.id = to;
}
