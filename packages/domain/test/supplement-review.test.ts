import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { copy, del, push, set, type Doc } from './paths';
import { exceptionPhraseArb, fillerArb, MINI, noiseArb } from './arbitraries/supplement-review';
import { SENSITIVITIES, SENSITIVITY_LEVELS, type Sensitivity } from '../src/sensitivities';
import * as api from '../src/supplements';
import {
  prepareReview,
  REVIEW_CATEGORY_IDS,
  reviewCategories,
  sensitivityConflicts,
  SOURCE_HOSTS,
  supplementReview,
  validateReviewContent,
} from '../src/supplements/review';
import type { Dose, Supplement, SupplementSource } from '../src/supplements/types';

const runs = { numRuns: 200, seed: 20261212 };
const root = new URL('../../../', import.meta.url);
const real = JSON.parse(
  readFileSync(new URL('content/supplements/review-categories.json', root), 'utf8'),
) as unknown;
const P = prepareReview(MINI);

const item = (name: string, o: { dose?: Dose; source?: SupplementSource } = {}): Supplement => ({
  id: 'x',
  source: o.source ?? 'self',
  stoppedOn: null,
  spec: {
    name,
    ...(o.dose ? { dose: o.dose } : {}),
    timing: { at: 'anytime' },
    frequency: { kind: 'daily' },
  },
});
const sens = (...ids: Sensitivity[]) => ids.map((id) => ({ id, level: 'allergy' as const }));
const doc = (): Doc => copy(MINI) as unknown as Doc;
const codes = (x: unknown): string[] => {
  const r = validateReviewContent(x);
  return r.ok ? [] : (r.issues ?? []).map((i) => `${i.code}@${i.path}`);
};

describe('content', () => {
  it('the committed file validates and uses allowlisted https sources', () => {
    const r = validateReviewContent(real);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.categories.map((c) => c.id).sort()).toEqual([...REVIEW_CATEGORY_IDS].sort());
    for (const s of r.value.sources) {
      const u = new URL(s.url);
      expect(u.protocol).toBe('https:');
      expect(SOURCE_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))).toBe(true);
    }
  });
  it('contains no brand-like or personal text markers', () => {
    expect(JSON.stringify(real)).not.toMatch(/§|@/);
  });
});

describe('validateReviewContent', () => {
  it('accepts the synthetic mini content', () => {
    expect(validateReviewContent(MINI).ok).toBe(true);
  });
  it.each([
    ['unknownKey@', (d: Doc) => set(d, 'extra', 1)],
    ['badShape@version', (d: Doc) => set(d, 'version', 'x')],
    ['outOfBounds@version', (d: Doc) => set(d, 'version', 0)],
    ['badText@reviewedOn', (d: Doc) => set(d, 'reviewedOn', 'soon')],
    ['unknownValue@categories[0].id', (d: Doc) => set(d, 'categories[0].id', 'nope')],
    ['duplicate@categories[1].id', (d: Doc) => set(d, 'categories[1].id', 'iron')],
    [
      'missingCategory@categories',
      (d: Doc) => set(d, 'categories', (d.categories as unknown[]).slice(1)),
    ],
    ['unknownSource@categories[0].sources[0]', (d: Doc) => set(d, 'categories[0].sources', ['zz'])],
    ['badUrl@sources[0].url', (d: Doc) => set(d, 'sources[0].url', 'http://www.efsa.europa.eu/x')],
    ['badUrl@sources[0].url', (d: Doc) => set(d, 'sources[0].url', 'https://evil.example/x')],
    ['badUrl@sources[0].url', (d: Doc) => set(d, 'sources[0].url', 'not a url')],
    ['blank@categories[0].name', (d: Doc) => set(d, 'categories[0].name', '  ')],
    [
      'tooLong@categories[0].aliases[0]',
      (d: Doc) => set(d, 'categories[0].aliases', ['a'.repeat(41)]),
    ],
    ['badText@categories[0].aliases[0]', (d: Doc) => set(d, 'categories[0].aliases', ['a\u0000b'])],
    ['blank@categories[0].aliases[0]', (d: Doc) => set(d, 'categories[0].aliases', ['-.-'])],
    [
      'duplicate@categories[0].aliases[1]',
      (d: Doc) => set(d, 'categories[0].aliases', ['Ferro', 'ferro']),
    ],
    ['outOfBounds@categories[0].aliases', (d: Doc) => set(d, 'categories[0].aliases', [])],
    [
      'unknownValue@ingredients[0].contains[0]',
      (d: Doc) => set(d, 'ingredients[0].contains', ['rock']),
    ],
    ['outOfBounds@ingredients[0].contains', (d: Doc) => set(d, 'ingredients[0].contains', [])],
    [
      'duplicate@ingredients[0].contains[1]',
      (d: Doc) => set(d, 'ingredients[0].contains', ['milk', 'milk']),
    ],
    ['unknownValue@freeFrom[0].removes[0]', (d: Doc) => set(d, 'freeFrom[0].removes', ['x'])],
    ['duplicate@ingredients[1].id', (d: Doc) => set(d, 'ingredients[1].id', 'milk')],
    ['duplicate@sources[1].id', (d: Doc) => push(d, 'sources', { ...(MINI.sources[0] as object) })],
    [
      'duplicate@freeFrom[1].phrase',
      (d: Doc) => push(d, 'freeFrom', { phrase: 'Sem  lactose', removes: ['lactose'] }),
    ],
    [
      'unknownValue@categories[2].doseAbove[0].unit',
      (d: Doc) => set(d, 'categories[2].doseAbove[0].unit', 'kg'),
    ],
    [
      'outOfBounds@categories[2].doseAbove[0].amount',
      (d: Doc) => set(d, 'categories[2].doseAbove[0].amount', 0),
    ],
    [
      'outOfBounds@categories[2].doseAbove[0].amount',
      (d: Doc) => set(d, 'categories[2].doseAbove[0].amount', Infinity),
    ],
    [
      'duplicate@categories[1].doseAbove[1].unit',
      (d: Doc) => set(d, 'categories[1].doseAbove[1].unit', 'mg'),
    ],
    ['badShape@categories[0]', (d: Doc) => set(d, 'categories[0]', 3)],
    ['badShape@sources[0]', (d: Doc) => set(d, 'sources[0]', 3)],
    ['badShape@ingredients[0]', (d: Doc) => set(d, 'ingredients[0]', 3)],
    ['badShape@freeFrom[0]', (d: Doc) => set(d, 'freeFrom[0]', 3)],
    ['badShape@categories[2].doseAbove[0]', (d: Doc) => set(d, 'categories[2].doseAbove[0]', 3)],
    [
      'badShape@categories[2].doseAbove[0].unit',
      (d: Doc) => set(d, 'categories[2].doseAbove[0].unit', 3),
    ],
    [
      'badShape@categories[2].doseAbove[0].amount',
      (d: Doc) => set(d, 'categories[2].doseAbove[0].amount', 'x'),
    ],
    [
      'outOfBounds@categories[2].doseAbove',
      (d: Doc) =>
        set(d, 'categories[2].doseAbove', [
          { amount: 1, unit: 'mg' },
          { amount: 1, unit: 'IU' },
          { amount: 1, unit: 'g' },
        ]),
    ],
    ['badShape@categories[0].sources[0]', (d: Doc) => set(d, 'categories[0].sources', [3])],
    ['badShape@categories[0].unless', (d: Doc) => set(d, 'categories[0].unless', 'x')],
    ['unknownKey@categories[0]', (d: Doc) => set(d, 'categories[0].extra', 1)],
    ['unknownKey@ingredients[0]', (d: Doc) => set(d, 'ingredients[0].unless', ['whey isolado'])],
    ['unknownValue@categories[8].unless[0]', (d: Doc) => set(d, 'categories[8].unless', ['vegan'])],
    ['badShape@ingredients[0].contains', (d: Doc) => set(d, 'ingredients[0].contains', 'x')],
    ['badShape@ingredients[0].contains[0]', (d: Doc) => set(d, 'ingredients[0].contains', [3])],
    ['badShape@categories[0].name', (d: Doc) => set(d, 'categories[0].name', 3)],
    ['badShape@categories[0].sources', (d: Doc) => set(d, 'categories[0].sources', 'x')],
    ['blank@freeFrom[0].phrase', (d: Doc) => set(d, 'freeFrom[0].phrase', '-.-')],
    ['badShape@sources[0].id', (d: Doc) => set(d, 'sources[0].id', 3)],
    ['badShape@sources[0].url', (d: Doc) => set(d, 'sources[0].url', 3)],
    ['badShape@ingredients[0].id', (d: Doc) => set(d, 'ingredients[0].id', 3)],
    ['badShape@freeFrom[0].phrase', (d: Doc) => set(d, 'freeFrom[0].phrase', 3)],
    ['badShape@categories[0].id', (d: Doc) => set(d, 'categories[0].id', 3)],
    ['badShape@reviewedOn', (d: Doc) => set(d, 'reviewedOn', 3)],
    ['outOfBounds@version', (d: Doc) => set(d, 'version', 1.5)],
    ['badShape@sources', (d: Doc) => set(d, 'sources', {})],
    ['unknownKey@categories[0]', (d: Doc) => set(d, 'categories[0].tip', 'x')],
  ] as [string, (d: Doc) => Doc][])('single fault gives %s', (expected, mutate) => {
    expect(codes(mutate(doc()))).toContain(expected);
  });
  it('rejects non-objects without throwing', () => {
    for (const x of [null, 1, 'x', [], undefined]) expect(codes(x)).toEqual(['badShape@']);
    del(doc(), 'freeFrom');
    expect(codes(del(doc(), 'freeFrom'))).toContain('badShape@freeFrom');
  });
  it('V1: total, deterministic and non-mutating on arbitrary JSON', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        const a = JSON.stringify(validateReviewContent(v));
        expect(JSON.stringify(validateReviewContent(v))).toBe(a);
      }),
      runs,
    );
    const frozen = (o: unknown): unknown => {
      if (o && typeof o === 'object') Object.values(o).forEach(frozen);
      return Object.freeze(o);
    };
    expect(validateReviewContent(frozen(copy(MINI))).ok).toBe(true);
  });
  it('issues never carry the offending text', () => {
    const r = validateReviewContent(set(doc(), 'categories[0].name', '§secret\u0000'));
    expect(JSON.stringify(r)).not.toContain('§');
  });
});

describe('name matching', () => {
  const cats = (n: string, dose?: Dose, source?: SupplementSource) =>
    reviewCategories(item(n, { ...(dose ? { dose } : {}), ...(source ? { source } : {}) }), P);
  it('matches whole-word phrases, folding accents, case and punctuation', () => {
    expect(cats('Ferro')).toEqual(['iron']);
    expect(cats('FERRO, bisglicinato')).toEqual(['iron']);
    expect(cats('Selénio')).toEqual(['selenium']);
    expect(cats('Ferroso')).toEqual([]);
    expect(cats('Magnesio ferro')).toEqual(['iron']);
  });
  it('reads only the name, never the notes', () => {
    const s = {
      ...item('Suplemento A'),
      spec: { ...item('x').spec, name: 'Suplemento A', notes: 'ferro' },
    };
    expect(reviewCategories(s, P)).toEqual([]);
  });
  it('an unless phrase hides only the alias occurrence it covers', () => {
    expect(cats('Sem cafeína')).toEqual([]);
    expect(cats('Cafeína')).toEqual(['stimulant']);
    expect(cats('Cafeína, versão sem cafeína')).toEqual(['stimulant']);
    expect(cats('Sem cafeína com ferro')).toEqual(['iron']);
  });
  it('M1: invariant under case/punctuation noise', () => {
    fc.assert(
      fc.property(noiseArb, fillerArb, (f, filler) => {
        const base = `${filler} vitamina D`.trim();
        expect(reviewCategories(item(f(base), { dose: { amount: 5000, unit: 'IU' } }), P)).toEqual(
          reviewCategories(item(base, { dose: { amount: 5000, unit: 'IU' } }), P),
        );
      }),
      runs,
    );
  });
  it('M2: filler words keep a match; an unless phrase hides only the occurrence it covers', () => {
    fc.assert(
      fc.property(fillerArb, fillerArb, (a, b) => {
        expect(cats(`${a} cafeina ${b}`)).toEqual(['stimulant']);
        expect(cats(`${a} sem cafeina ${b}`)).toEqual([]);
        expect(cats(`${a} cafeina ${b} sem cafeina`)).toEqual(['stimulant']);
      }),
      runs,
    );
  });
});

describe('dose gate', () => {
  const d = (amount: number, unit: Dose['unit']) =>
    reviewCategories(item('Vitamina D', { dose: { amount, unit } }), P);
  it('needs a comparable dose strictly above the threshold', () => {
    expect(reviewCategories(item('Vitamina D'), P)).toEqual([]);
    expect(d(100, 'mcg')).toEqual([]);
    expect(d(100.01, 'mcg')).toEqual(['vitaminD']);
    expect(d(0.1, 'mg')).toEqual([]);
    expect(d(0.2, 'mg')).toEqual(['vitaminD']);
    expect(d(4000, 'IU')).toEqual([]);
    expect(d(4001, 'IU')).toEqual(['vitaminD']);
    for (const u of ['capsule', 'tablet', 'sachet', 'scoop', 'drop', 'ml'] as const)
      expect(d(20, u)).toEqual([]);
  });
  it('missing threshold of the dose kind never matches', () => {
    const z = (amount: number, unit: Dose['unit']) =>
      reviewCategories(item('Zinco', { dose: { amount, unit } }), P);
    expect(z(90000, 'IU')).toEqual([]);
    expect(z(26, 'mg')).toEqual(['zinc']);
    expect(z(0.025, 'g')).toEqual([]);
    expect(z(0.026, 'g')).toEqual(['zinc']);
  });
  it('an IU-only threshold never matches a mass dose', () => {
    const d2 = set(doc(), 'categories[2].doseAbove', [{ amount: 4000, unit: 'IU' }]);
    const p2 = prepareReview(d2 as unknown as typeof MINI);
    const r = (amount: number, unit: Dose['unit']) =>
      reviewCategories(item('Vitamina D', { dose: { amount, unit } }), p2);
    expect(r(5000, 'mcg')).toEqual([]);
    expect(r(5000, 'IU')).toEqual(['vitaminD']);
  });
  it('M4: equal masses in g/mg/mcg agree', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100000 }), (mg) => {
        const r = (amount: number, unit: Dose['unit']) =>
          reviewCategories(item('Zinco', { dose: { amount, unit } }), P).length;
        expect(r(mg / 1000, 'g')).toBe(r(mg, 'mg'));
        expect(r(mg * 1000, 'mcg')).toBe(r(mg, 'mg'));
        expect(r(mg, 'mg')).toBe(mg > 25 ? 1 : 0);
      }),
      runs,
    );
  });
});

describe('source gate (M3)', () => {
  it('only self-chosen items get category notes; conflicts ignore the source', () => {
    fc.assert(
      fc.property(fc.constantFrom('dietitian', 'otherProfessional' as const), (src) => {
        expect(reviewCategories(item('Ferro', { source: src }), P)).toEqual([]);
        const a = supplementReview(item('Whey', { source: src }), P, sens('milk'));
        const b = supplementReview(item('Whey', { source: 'self' }), P, sens('milk'));
        expect(a.categories).toEqual([]);
        expect(a.conflicts).toEqual(b.conflicts);
      }),
      runs,
    );
  });
});

describe('conflicts', () => {
  const c = (name: string, ...ids: Sensitivity[]) =>
    sensitivityConflicts(item(name).spec, P, sens(...ids)).map((x) => x.sensitivity);
  it('lactose and milk table', () => {
    expect(c('Whey', 'lactose')).toEqual(['lactose']);
    expect(c('Whey sem lactose', 'lactose')).toEqual([]);
    expect(c('Whey sem lactose', 'milk')).toEqual(['milk']);
    expect(c('Lactose', 'milk')).toEqual([]);
    expect(c('Lactose', 'lactose')).toEqual(['lactose']);
  });
  it('allergen hints fail safe: qualifier words never hide them', () => {
    expect(c('Ómega 3', 'fish')).toEqual(['fish']);
    expect(c('Ómega 3 de algas', 'fish')).toEqual(['fish']);
    expect(c('Ómega 3', 'milk')).toEqual([]);
    const real2 = validateReviewContent(real);
    const pr = real2.ok ? prepareReview(real2.value) : P;
    const f = (n: string, id: Sensitivity) =>
      sensitivityConflicts(item(n).spec, pr, sens(id)).map((x) => x.sensitivity);
    expect(f('Óleo de peixe e algas', 'fish')).toEqual(['fish']);
    expect(f('Ómega 3 vegan', 'fish')).toEqual(['fish']);
    expect(f('Krill vegan', 'crustaceans')).toEqual(['crustaceans']);
    expect(f('Glucosamina vegan', 'crustaceans')).toEqual(['crustaceans']);
    expect(f('Leite de coco e leite', 'milk')).toEqual(['milk']);
    expect(f('Trigo sarraceno e trigo', 'gluten')).toEqual(['gluten']);
  });
  it('C2: adding an exception phrase anywhere never removes an allergen conflict', () => {
    const real2 = validateReviewContent(real);
    const pr = real2.ok ? prepareReview(real2.value) : P;
    const nameArb2 = fc.constantFrom(
      'Whey', 'Omega 3', 'Leite', 'Trigo', 'Noz', 'Milk', 'Glucosamina', 'Krill', 'Cafeina',
      'Suplemento A', 'Leite de', 'Trigo e cevada',
    ); // prettier-ignore
    fc.assert(
      fc.property(
        fc.constantFrom(P, pr),
        nameArb2,
        fillerArb,
        exceptionPhraseArb,
        fc.boolean(),
        (prep, name, filler, phrase, before) => {
          const all = SENSITIVITIES.map((id) => ({ id, level: 'allergy' as const }));
          const run = (n: string) => sensitivityConflicts(item(n).spec, prep, all);
          const base = run(`${filler} ${name}`);
          const plus = run(before ? `${phrase} ${filler} ${name}` : `${filler} ${name} ${phrase}`);
          expect(plus).toEqual(expect.arrayContaining(base));
        },
      ),
      runs,
    );
  });
  it('keeps the level, canonical order and the strictest duplicate', () => {
    const r = sensitivityConflicts(item('Whey').spec, P, [
      { id: 'lactose', level: 'smallOk' },
      { id: 'milk', level: 'strict' },
      { id: 'lactose', level: 'allergy' },
    ]);
    expect(r).toEqual([
      { sensitivity: 'milk', level: 'strict' },
      { sensitivity: 'lactose', level: 'allergy' },
    ]);
    expect(sensitivityConflicts(item('Whey').spec, P, [])).toEqual([]);
  });
  const sensArb = fc.uniqueArray(fc.constantFrom(...SENSITIVITIES), { maxLength: 6 });
  const nameArb = fc.constantFrom('Whey', 'Whey sem lactose', 'Omega 3', 'Lactose', 'Suplemento A');
  it('C1: subset of given, monotone in sensitivities, free-from never adds', () => {
    fc.assert(
      fc.property(
        sensArb,
        sensArb,
        nameArb,
        fc.constantFrom(...SENSITIVITY_LEVELS),
        (a, extra, name, level) => {
          const run = (ids: Sensitivity[], n: string) =>
            sensitivityConflicts(
              item(n).spec,
              P,
              ids.map((id) => ({ id, level })),
            ).map((x) => x.sensitivity);
          const base = run(a, name);
          expect(base.every((s) => a.includes(s))).toBe(true);
          expect(base).toEqual(SENSITIVITIES.filter((s) => base.includes(s)));
          const more = run([...a, ...extra], name);
          expect(base.every((s) => more.includes(s))).toBe(true);
          const freed = run(a, `${name} sem lactose`);
          expect(freed.every((s) => base.includes(s))).toBe(true);
        },
      ),
      runs,
    );
  });
  it('P1: a section marker in the name or notes never reaches any output', () => {
    const s = {
      ...item('Ferro whey §x'),
      spec: { ...item('x').spec, name: 'Ferro whey §x', notes: '§y' },
    };
    expect(JSON.stringify(supplementReview(s, P, sens('milk', 'lactose')))).not.toContain('§');
  });
});

describe('safety', () => {
  it('exports no recommendation, score or severity name', () => {
    const banned = /recommend|suggest|advice|score|severity|risk|danger|dose.?limit/i;
    const names = Object.keys(api).filter((n) => /review|conflict|SOURCE_HOSTS/i.test(n));
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((n) => banned.test(n))).toEqual([]);
    const out = supplementReview(item('Ferro'), P, sens('milk'));
    expect(Object.keys(out).filter((k) => banned.test(k))).toEqual([]);
  });
});

describe('committed content behaviour', () => {
  const r = validateReviewContent(real);
  const prepared = r.ok ? prepareReview(r.value) : prepareReview(MINI);
  it('gates by name and dose on the real list, in canonical order', () => {
    const k = (iu: number) =>
      reviewCategories(
        item('Vitamina K2 + Vitamina D3', { dose: { amount: iu, unit: 'IU' } }),
        prepared,
      );
    expect(k(5000)).toEqual(['vitaminD', 'vitaminK']);
    expect(k(10)).toEqual(['vitaminK']);
  });
  it('flags example names', () => {
    expect(reviewCategories(item('Ferro'), prepared)).toEqual(['iron']);
    expect(reviewCategories(item('Pré-treino sem cafeína'), prepared)).toEqual(['stimulant']);
    expect(reviewCategories(item('Sem cafeína'), prepared)).toEqual([]);
    expect(reviewCategories(item('Hipericão'), prepared)).toEqual(['herbalInteraction']);
    expect(
      sensitivityConflicts(item('Ómega 3 de algas').spec, prepared, sens('fish')),
    ).toHaveLength(1);
    expect(reviewCategories(item('Sinefrina'), prepared)).toEqual([]);
    expect(sensitivityConflicts(item('Krill').spec, prepared, sens('crustaceans'))).toHaveLength(1);
  });
  it('plural and common names reach the same allergen as the singular', () => {
    const table: [string, Sensitivity][] = [
      ['Proteína com nozes', 'nuts'],
      ['Mix de amêndoas', 'nuts'],
      ['Mix de avelãs', 'nuts'],
      ['Snack de cajus', 'nuts'],
      ['Complexo com ovos', 'eggs'],
      ['Ostras em pó', 'molluscs'],
      ['Extrato de amendoins', 'peanuts'],
      ['Farinha de tremoços', 'lupin'],
      ['Sementes de sésamo', 'sesame'],
      ['Mexilhões de lábios verdes', 'molluscs'],
    ];
    for (const [name, s] of table)
      expect(sensitivityConflicts(item(name).spec, prepared, sens(s)), name).toHaveLength(1);
  });
  it('plural weight-loss names are flagged', () => {
    for (const n of ['Fat burners', 'Queimadores de gordura', 'Termogénicos', 'Pré-treinos'])
      expect(reviewCategories(item(n), prepared), n).toHaveLength(1);
  });
});

describe('committed thresholds and IU conversions (sources in content/supplements/NOTICE.md)', () => {
  const r = validateReviewContent(real);
  const content = r.ok ? r.value : MINI;
  const prepared = prepareReview(content);
  const gate = (id: string, unit: 'mcg' | 'mg' | 'IU') =>
    content.categories.find((c) => c.id === id)?.doseAbove?.find((t) => t.unit === unit)?.amount;
  const at = (name: string, amount: number, unit: Dose['unit']) =>
    reviewCategories(item(name, { dose: { amount, unit } }), prepared);

  it('mass thresholds equal the EFSA adult ULs', () => {
    expect(gate('vitaminA', 'mcg')).toBe(3000);
    expect(gate('vitaminD', 'mcg')).toBe(100);
    expect(gate('vitaminE', 'mg')).toBe(300);
    expect(gate('zinc', 'mg')).toBe(25);
    expect(gate('selenium', 'mcg')).toBe(255);
    expect(gate('magnesium', 'mg')).toBe(250);
  });

  it('vitamin D: EFSA 1 ug = 40 IU, so 100 ug = 4000 IU', () => {
    expect(gate('vitaminD', 'IU')).toBe(100 * 40);
    expect(at('Vitamina D3', 4000, 'IU')).toEqual([]);
    expect(at('Vitamina D3', 4001, 'IU')).toEqual(['vitaminD']);
  });

  it('vitamin A: 1 IU = 0.3 ug retinol, so 3000 ug RE = 10000 IU', () => {
    expect(gate('vitaminA', 'IU')).toBe(Math.round(3000 / 0.3));
    expect(at('Vitamina A', 10000, 'IU')).toEqual([]);
    expect(at('Vitamina A', 10001, 'IU')).toEqual(['vitaminA']);
  });

  it('vitamin E: the IU threshold is the lower one, from the form with most mg per IU', () => {
    // EFSA 2024 vitamin E opinion, Table 3: mg of free alpha-tocopherol per IU. The UL (300 mg)
    // applies to all stereoisomeric forms, so synthetic all-rac counts at its full mass.
    const mgPerIu = { natural: 0.67, synthetic: 0.91 } as const;
    const iuAtUl = (f: keyof typeof mgPerIu) => 300 / mgPerIu[f];
    const expected = Math.floor(Math.min(iuAtUl('natural'), iuAtUl('synthetic')));
    expect(expected).toBe(329);
    expect(gate('vitaminE', 'IU')).toBe(expected);
    // At the threshold neither form exceeds the UL; one IU above, the synthetic form does.
    for (const f of ['natural', 'synthetic'] as const)
      expect(expected * mgPerIu[f]).toBeLessThanOrEqual(300);
    expect((expected + 1) * mgPerIu.synthetic).toBeGreaterThan(300);
    expect(at('Vitamina E', 329, 'IU')).toEqual([]);
    expect(at('Vitamina E', 330, 'IU')).toEqual(['vitaminE']);
    expect(at('Vitamina E', 400, 'IU')).toEqual(['vitaminE']);
  });
});

describe('committed allergen aliases (EU 1169/2011 Annex II groups)', () => {
  const r = validateReviewContent(real);
  const prepared = prepareReview(r.ok ? r.value : MINI);
  const hits = (name: string, id: Sensitivity) =>
    sensitivityConflicts(item(name).spec, prepared, sens(id)).length;

  it('every Annex II group is reachable from a pt-PT name', () => {
    const table: [string, Sensitivity][] = [
      ['Glúten', 'gluten'],
      ['Gluten', 'gluten'],
      ['Gérmen de trigo', 'gluten'],
      ['Trigo', 'gluten'],
      ['Centeio', 'gluten'],
      ['Espelta', 'gluten'],
      ['Crustáceos', 'crustaceans'],
      ['Marisco', 'crustaceans'],
      ['Ovo', 'eggs'],
      ['Óleo de peixe', 'fish'],
      ['Oleodepeixe', 'fish'],
      ['Ómega3', 'fish'],
      ['Colagénio de peixe', 'fish'],
      ['Amendoim', 'peanuts'],
      ['Soja', 'soy'],
      ['Soya', 'soy'],
      ['Leite', 'milk'],
      ['Frutos de casca rija', 'nuts'],
      ['Pistácio', 'nuts'],
      ['Aipo', 'celery'],
      ['Mostarda', 'mustard'],
      ['Sésamo', 'sesame'],
      ['Sulfitos', 'sulphites'],
      ['Metabissulfito de sódio', 'sulphites'],
      ['Tremoço', 'lupin'],
      ['Moluscos', 'molluscs'],
      ['Marisco', 'molluscs'],
      ['Lactose', 'lactose'],
    ];
    for (const [name, s] of table) expect(hits(name, s), name).toBe(1);
  });

  it('only an explicit free-from claim clears a hint; look-alikes fail safe', () => {
    for (const name of ['Proteína sem glúten', 'Isento de glúten'])
      expect(hits(name, 'gluten'), name).toBe(0);
    const failSafe: [string, Sensitivity][] = [
      ['Trigo sarraceno', 'gluten'],
      ['Noz-moscada', 'nuts'],
      ['Leite de coco', 'milk'],
      ['Milk thistle', 'milk'],
      ['Ómega3 de algas', 'fish'],
    ];
    for (const [name, s] of failSafe) expect(hits(name, s), name).toBe(1);
  });

  it('a look-alike word never hides a real allergen in the same name', () => {
    expect(hits('Trigo sarraceno e cevada', 'gluten')).toBe(1);
    expect(hits('Noz-moscada e amêndoa', 'nuts')).toBe(1);
    expect(hits('Leite de coco com whey', 'milk')).toBe(1);
  });
});
