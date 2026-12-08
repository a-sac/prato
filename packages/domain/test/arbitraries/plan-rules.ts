import fc from 'fast-check';
import type { DraftMacroTargets, PlanDraftInput } from '../../src/plan-rules/import';
import { MACRO_KEYS, SLOT_ORDER } from '../../src/plan-rules/types';
import type {
  DayType,
  ExchangeGroup,
  MacroTargets,
  PlanRulesContent,
  Rule,
  Slot,
  PlanSource,
  Target,
} from '../../src/plan-rules/types';

/** Hand-written synthetic plan (no real data). */
export const SYNTHETIC_PLAN: PlanRulesContent = {
  groups: [
    {
      id: 'cereais',
      name: 'Cereais',
      equivalents: [
        { food: 'Arroz cozido', grams: 110, measure: '4 colheres de sopa' },
        { food: 'Pão de mistura', grams: 50 },
      ],
    },
    { id: 'fruta', name: 'Fruta', equivalents: [{ food: 'Maçã', grams: 150, measure: '1 média' }] },
    { id: 'proteina', name: 'Proteína', equivalents: [{ food: 'Peixe', grams: 120 }] },
  ],
  slots: [
    {
      kind: 'breakfast',
      dayTypes: ['rest', 'training'],
      exchanges: [{ groupId: 'cereais', portions: 1.5 }],
    },
    {
      kind: 'lunch',
      dayTypes: ['rest', 'training'],
      exchanges: [
        { groupId: 'cereais', portions: 2 },
        { groupId: 'proteina', portions: 1 },
      ],
      targets: { kcal: { min: 550, max: 650, source: 'derived', reviewStatus: 'pending' } },
    },
    { kind: 'postWorkout', dayTypes: ['training'], exchanges: [{ groupId: 'fruta', portions: 1 }] },
    {
      kind: 'dinner',
      dayTypes: ['rest', 'training'],
      exchanges: [{ groupId: 'proteina', portions: 1 }],
    },
  ],
  daily: {
    rest: {
      kcal: { min: 1900, max: 2100, source: 'dietitian', reviewStatus: 'confirmedByDietitian' },
      proteinG: { min: 120, max: 140, source: 'dietitian', reviewStatus: 'confirmedByDietitian' },
      carbsG: { min: 220, max: 260, source: 'dietitian', reviewStatus: 'confirmedByDietitian' },
      fatG: { min: 60, max: 70, source: 'dietitian', reviewStatus: 'confirmedByDietitian' },
    },
    training: {
      kcal: { min: 2300, max: 2500, source: 'estimated', reviewStatus: 'pending', method: 'x' },
    },
  },
  rules: [
    {
      kind: 'count',
      id: 'peixe-semana',
      subject: { type: 'group', id: 'proteina' },
      per: 'week',
      min: 3,
      text: 'Peixe pelo menos 3 vezes por semana',
    },
    { kind: 'note', id: 'sem-fritos', text: 'Evitar fritos' },
  ],
  tolerance: { pct: 0.1 },
  notes: 'Beber água ao longo do dia',
};

const textArb = fc.constantFrom('Texto', 'Arroz', 'Fruta da época', 'a'.repeat(80));
const pctArb = fc.integer({ min: 0, max: 25 }).map((n) => n / 100);

const targetArb = (lo: number, hi: number): fc.Arbitrary<Target> =>
  fc
    .record({
      a: fc.integer({ min: lo, max: hi }),
      b: fc.integer({ min: lo, max: hi }),
      source: fc.constantFrom('dietitian', 'derived', 'estimated' as const),
      reviewStatus: fc.constantFrom('pending', 'confirmedByDietitian' as const),
    })
    .filter(({ a, b, source }) => source !== 'estimated' || a !== b)
    .map(({ a, b, source, reviewStatus }) => ({
      min: Math.min(a, b),
      max: Math.max(a, b),
      source,
      reviewStatus,
    }));

const macrosArb = (kcal: [number, number], p: number, c: number, f: number, fi: number) =>
  fc.record(
    {
      kcal: targetArb(...kcal),
      proteinG: targetArb(0, p),
      carbsG: targetArb(0, c),
      fatG: targetArb(0, f),
      fibreG: targetArb(0, fi),
    },
    { requiredKeys: [] },
  ) as fc.Arbitrary<MacroTargets>;

const groupsArb: fc.Arbitrary<ExchangeGroup[]> = fc
  .array(
    fc.record({
      name: textArb,
      equivalents: fc.uniqueArray(
        fc.record(
          {
            food: fc.integer({ min: 0, max: 99 }).map((n) => `Alimento ${String(n)}`),
            grams: fc.integer({ min: 1, max: 10000 }).map((n) => n / 10),
            measure: textArb,
          },
          { requiredKeys: ['food', 'grams'] },
        ),
        { minLength: 1, maxLength: 6, selector: (e) => e.food },
      ),
    }),
    { minLength: 1, maxLength: 6 },
  )
  .map((gs) => gs.map((g, i) => ({ id: `g-${String(i)}`, ...g })));

const slotsArb = (groupIds: readonly string[]): fc.Arbitrary<Slot[]> =>
  fc
    .array(
      fc.record(
        {
          split: fc.constantFrom('none', 'both', 'split', 'rest', 'training'),
          exchanges: fc.uniqueArray(
            fc.record({
              groupId: fc.constantFrom(...groupIds),
              portions: fc.integer({ min: 1, max: 80 }).map((n) => n / 4),
            }),
            { maxLength: 4, selector: (e) => e.groupId },
          ),
          targets: macrosArb([0, 2500], 200, 500, 150, 80),
          notes: textArb,
        },
        { requiredKeys: ['split', 'exchanges'] },
      ),
      { minLength: SLOT_ORDER.length, maxLength: SLOT_ORDER.length },
    )
    .map((rows) =>
      rows.flatMap(({ split, ...rest }, i) => {
        const kind = SLOT_ORDER[i] ?? 'breakfast';
        const mk = (dayTypes: DayType[]): Slot => ({ kind, dayTypes, ...rest });
        if (split === 'none') return [];
        if (split === 'both') return [mk(['rest', 'training'])];
        if (split === 'split') return [mk(['training']), mk(['rest'])];
        return [mk([split])];
      }),
    )
    .chain((slots) => fc.shuffledSubarray(slots, { minLength: Math.min(1, slots.length) }))
    .map((slots) => slots.slice(0, 12));

const rulesArb = (groupIds: readonly string[]): fc.Arbitrary<Rule[]> =>
  fc
    .array(
      fc.oneof(
        fc
          .record({
            subject: fc.oneof(
              fc.record({ type: fc.constant('group' as const), id: fc.constantFrom(...groupIds) }),
              fc.record({
                type: fc.constant('tag' as const),
                id: fc.constantFrom('peixe', 'fritos'),
              }),
            ),
            per: fc.constantFrom('day', 'week' as const),
            a: fc.integer({ min: 0, max: 20 }),
            b: fc.integer({ min: 0, max: 20 }),
            which: fc.constantFrom('min', 'max', 'both'),
            text: textArb,
          })
          .map(({ a, b, which, ...r }) => ({
            kind: 'count' as const,
            ...r,
            ...(which !== 'max' ? { min: Math.min(a, b) } : {}),
            ...(which !== 'min' ? { max: Math.max(a, b) } : {}),
          })),
        fc.record({ kind: fc.constant('note' as const), text: textArb }),
      ),
      { maxLength: 8 },
    )
    .map((rs) => rs.map((r, i) => ({ id: `r-${String(i)}`, ...r })));

/** Any content within `PLAN_BOUNDS` (warnings allowed, no errors). */
export const validPlanArb: fc.Arbitrary<PlanRulesContent> = groupsArb.chain((groups) => {
  const ids = groups.map((g) => g.id);
  return fc.record(
    {
      groups: fc.constant(groups),
      slots: slotsArb(ids),
      daily: fc.record(
        {
          rest: macrosArb([800, 6000], 400, 1000, 300, 150),
          training: macrosArb([800, 6000], 400, 1000, 300, 150),
        },
        { requiredKeys: ['rest'] },
      ),
      rules: rulesArb(ids),
      tolerance: fc.record({ pct: pctArb }),
      notes: textArb,
    },
    { requiredKeys: ['groups', 'slots', 'daily', 'rules'] },
  );
});

/** Labels stripped: an `estimated` target keeps `estimated: true`, any other becomes printed. */
export function toDraftMacros(m: MacroTargets): DraftMacroTargets {
  return Object.fromEntries(
    MACRO_KEYS.flatMap((k) => {
      const t = m[k];
      if (!t) return [];
      const marker = t.source === 'estimated' ? { estimated: true } : {};
      return [[k, { min: t.min, max: t.max, ...marker }]];
    }),
  );
}

/** The MCP-expressible input of valid content (labels and `foodId` stripped). */
export function toDraftInput(c: PlanRulesContent): PlanDraftInput {
  return {
    ...c,
    groups: c.groups.map((g) => ({
      ...g,
      equivalents: g.equivalents.map((e) => ({
        food: e.food,
        grams: e.grams,
        ...(e.measure === undefined ? {} : { measure: e.measure }),
      })),
    })),
    slots: c.slots.map(({ targets, ...s }) =>
      targets ? { ...s, targets: toDraftMacros(targets) } : s,
    ),
    daily: {
      rest: toDraftMacros(c.daily.rest),
      ...(c.daily.training ? { training: toDraftMacros(c.daily.training) } : {}),
    },
  };
}

/** Any valid plan as MCP draft input. */
export const validDraftArb: fc.Arbitrary<PlanDraftInput> = validPlanArb.map(toDraftInput);

/** Deep copy whose every free-text string is prefixed; with `ids`, ids and slugs are too. */
export function markStrings(c: PlanRulesContent, mark: string, ids: boolean): PlanRulesContent {
  const TEXT = new Set(['name', 'food', 'measure', 'text', 'notes', 'method', 'foodId']);
  const ID = new Set(['id', 'groupId']);
  const go = (v: unknown, key: string): unknown => {
    if (typeof v === 'string') return TEXT.has(key) || (ids && ID.has(key)) ? `${mark}${v}` : v;
    if (Array.isArray(v)) return v.map((x) => go(x, key));
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x, k)]));
    return v;
  };
  return go(c, '') as PlanRulesContent;
}

const range = (lo: number, hi: number) =>
  fc.integer({ min: lo, max: hi }).map((n) => String.fromCodePoint(n));

/**
 * One character the plain-text rule rejects (029a's ranges plus NUL, soft hyphen and lone
 * surrogates). Includes LF: callers that allow line breaks filter it out.
 */
export const unsafeCodePointArb: fc.Arbitrary<string> = fc.oneof(
  range(0x00, 0x1f),
  range(0x7f, 0x9f),
  fc.constantFrom('\u0000', '\u00AD', '\u061C', '\u2060', '\u2028', '\u2029', '\uFEFF'),
  range(0x200b, 0x200f),
  range(0x202a, 0x202e),
  range(0x2066, 0x2069),
  range(0xe0000, 0xe007f),
  fc.integer({ min: 0xd800, max: 0xdfff }).map((n) => String.fromCharCode(n)),
);

export const PERSON_A = 'p-a';
export const PERSON_B = 'p-b';
export type TestPerson = typeof PERSON_A | typeof PERSON_B;

/** One step of the P6 lifecycle model. `pick` chooses among matching versions, if any. */
export type VersionOp =
  | {
      readonly kind: 'save';
      readonly person: TestPerson;
      readonly content: PlanRulesContent;
      readonly valid: boolean;
      readonly id: 'fresh' | 'own' | 'other';
      readonly pick: number;
      readonly source: PlanSource;
    }
  | {
      readonly kind: 'activate';
      readonly person: TestPerson;
      readonly target: 'ownDraft' | 'ownNonDraft' | 'other' | 'unknown';
      readonly pick: number;
      readonly date: string;
    };

/** Valid content, or valid content with exactly one fault (`valid: false`). */
const faultyPlanArb: fc.Arbitrary<{ content: PlanRulesContent; valid: boolean }> = fc
  .tuple(validPlanArb, fc.constantFrom('none', 'none', 'tolerance', 'nul', 'bidi'))
  .map(([c, fault]) => {
    if (fault === 'tolerance') return { content: { ...c, tolerance: { pct: 0.5 } }, valid: false };
    if (fault === 'nul') return { content: { ...c, notes: 'a\u0000b' }, valid: false };
    if (fault === 'bidi') {
      const [g, ...rest] = c.groups;
      if (!g) return { content: c, valid: true };
      return { content: { ...c, groups: [{ ...g, name: '\u202Eabc' }, ...rest] }, valid: false };
    }
    return { content: c, valid: true };
  });

/** Dates for activation, including an impossible one. */
export const ACTIVATION_DATES = [
  '2026-01-01',
  '2026-02-01',
  '2026-02-28',
  '2026-02-30',
  '2026-03-01',
  '2026-06-15',
] as const;

export const versionOpArb: fc.Arbitrary<VersionOp> = fc.oneof(
  fc
    .record({
      person: fc.constantFrom(PERSON_A, PERSON_B),
      plan: faultyPlanArb,
      id: fc.constantFrom('fresh', 'fresh', 'own', 'other' as const),
      pick: fc.nat(),
      source: fc.constantFrom('pdf', 'images', 'manual', 'claude' as const),
    })
    .map(({ plan, ...r }) => ({ kind: 'save' as const, ...plan, ...r })),
  fc.record({
    kind: fc.constant('activate' as const),
    person: fc.constantFrom(PERSON_A, PERSON_B),
    target: fc.constantFrom('ownDraft', 'ownDraft', 'ownNonDraft', 'other', 'unknown' as const),
    pick: fc.nat(),
    date: fc.constantFrom(...ACTIVATION_DATES),
  }),
);

export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}
