import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CATEGORY_OF_FOOD,
  CONTAINS_OF_FOOD,
  days,
  eater,
  input as baseInput,
  PLAN,
  recipe,
} from '../../test/arbitraries/planner';
import type { PlanRulesContent } from '../plan-rules/types';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { SENSITIVITY_LEVELS } from '../sensitivities';
import { checkWeek, isWeekValid } from './check';
import { generateWeek } from './generate';
import { checkAll, checkPersonal, personalKey } from './personal';
import type {
  CheckedPersonalMeal,
  Eater,
  PersonalMeal,
  PlannerInput,
  PlannerRecipe,
  WeekPlanDraft,
} from './types';

/** Synthetic: extra foods so personal slots have choices. */
const CATS = {
  ...CATEGORY_OF_FOOD,
  'f-pear': 'fruit',
  'f-orange': 'fruit',
  'f-yogurt': 'dairy',
  'f-milk': 'dairy',
} as const;
const CONTAINS = {
  ...CONTAINS_OF_FOOD,
  'f-pear': [],
  'f-orange': [],
  'f-yogurt': ['milk'],
  'f-milk': ['milk', 'lactose'],
} as const;

/** PLAN plus breakfast (1 cereal, 1 dairy, 1 fruit) and an afternoon snack (1 fruit). */
const PLAN_P: PlanRulesContent = {
  ...PLAN,
  groups: [
    ...PLAN.groups,
    {
      id: 'fruta',
      name: 'Fruta',
      equivalents: [
        { food: 'Maçã', grams: 150, foodId: 'f-apple' },
        { food: 'Pera', grams: 150, foodId: 'f-pear' },
        { food: 'Laranja', grams: 180, foodId: 'f-orange' },
      ],
    },
    {
      id: 'laticinios',
      name: 'Laticínios',
      equivalents: [
        { food: 'Iogurte', grams: 125, foodId: 'f-yogurt' },
        { food: 'Leite', grams: 200, foodId: 'f-milk' },
        { food: 'Queijo', grams: 30, foodId: 'f-cheese' },
      ],
    },
  ],
  slots: [
    ...PLAN.slots,
    {
      kind: 'breakfast',
      dayTypes: ['rest', 'training'],
      exchanges: [
        { groupId: 'cereais', portions: 1 },
        { groupId: 'laticinios', portions: 1 },
        { groupId: 'fruta', portions: 1 },
      ],
    },
    {
      kind: 'afternoonSnack',
      dayTypes: ['rest', 'training'],
      exchanges: [{ groupId: 'fruta', portions: 1 }],
    },
  ],
};

const withRule = (
  plan: PlanRulesContent,
  ...rules: PlanRulesContent['rules']
): PlanRulesContent => ({
  ...plan,
  rules: [...plan.rules, ...rules],
});

/** Everyone out for lunch and dinner unless `home`: personal slots only. */
const input = (o: Partial<PlannerInput> = {}, home = false): PlannerInput =>
  baseInput({
    categoryOfFood: CATS,
    containsOfFood: CONTAINS,
    eaters: [eater('m-a', { rules: PLAN_P }), eater('m-b')],
    days: home
      ? days()
      : days(['m-a', 'm-b'], () => ({ lunch: { diners: [] }, dinner: { diners: [] } })),
    recipes: [],
    ...o,
  });

function draft(inp: PlannerInput): WeekPlanDraft {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(`invalid: ${JSON.stringify(r.issues)}`);
  expect(isWeekValid(checkWeek(r.value, inp))).toBe(true);
  for (const e of inp.eaters)
    expect(
      checkPersonal(r.value, r.value.personal[e.memberId]?.meals ?? [], e.memberId, inp),
    ).toEqual([]);
  return r.value;
}

const mealsOf = (d: WeekPlanDraft, id: string): readonly PersonalMeal[] =>
  d.personal[id]?.meals ?? [];

/** A known breakfast recipe: 1 cereal + 1 dairy + 1 fruit per serving (exact PLAN_P breakfast). */
const breakfast = (id: string, o: Partial<PlannerRecipe> = {}): PlannerRecipe =>
  recipe(id, {
    meals: [],
    tags: ['breakfast'],
    protein: 'dairy',
    totalMinutes: 5,
    servings: 1,
    contains: ['milk', 'gluten'],
    ingredients: [
      { key: 'a', foodId: 'f-bread', grams: 50 },
      { key: 'b', foodId: 'f-yogurt', grams: 125 },
      { key: 'c', foodId: 'f-apple', grams: 150 },
    ],
    ...o,
  });

const foodsOf = (ms: readonly PersonalMeal[]) => ms.flatMap((m) => m.items.map((i) => i.foodId));

describe('personal slots with a plan (030b)', () => {
  it('plans every non-lunch/dinner slot of the day type, one equivalent per exchange', () => {
    const d = draft(input());
    const ms = mealsOf(d, 'm-a');
    expect(ms).toHaveLength(14);
    expect(ms.map((m) => m.key).slice(0, 2)).toEqual([
      personalKey('2027-01-04', 'breakfast', 'm-a'),
      personalKey('2027-01-04', 'afternoonSnack', 'm-a'),
    ]);
    expect(ms.map((m) => m.key)).toEqual(
      [...ms].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((m) => m.key),
    );
    for (const m of ms) {
      expect(m.recipeId).toBeNull();
      expect(m.scale).toBe(1);
      expect(m.fit).toBe('within');
      expect(m.gaps).toEqual([]);
      const groups = m.items.map((i) => i.groupId);
      expect(groups).toEqual(
        m.slot === 'breakfast' ? ['cereais', 'laticinios', 'fruta'] : ['fruta'],
      );
      for (const i of m.items) {
        expect(i.portions).toBe(1);
        const eq = PLAN_P.groups.find((g) => g.id === i.groupId)?.equivalents[i.equivalent];
        expect(i.foodId).toBe(eq?.foodId);
        expect(i.grams).toBe(eq?.grams);
      }
    }
  });

  it('uses each food at most twice a week before relaxing variety, and says so', () => {
    const ms = mealsOf(draft(input()), 'm-a');
    // 14 fruit items, 3 fruits: 6 within the limit, then relaxed.
    const breakfasts = ms.filter((m) => m.slot === 'breakfast');
    const cereals = breakfasts.map((m) => m.items[0]?.foodId);
    for (const f of ['f-rice', 'f-bread', 'f-potato'])
      expect(cereals.filter((x) => x === f).length).toBeGreaterThanOrEqual(2);
    const firstSix = ms.slice(0, 6).flatMap((m) => m.items.map((i) => i.foodId));
    for (const f of new Set(firstSix))
      expect(firstSix.filter((x) => x === f).length).toBeLessThanOrEqual(2);
    expect(ms.some((m) => m.why.includes('relaxedVariety'))).toBe(true);
    for (const m of ms.filter((x) => !x.why.includes('relaxedVariety')))
      expect(m.why[0]).toBe('fitsSlot');
  });

  it('never uses a food that hits an allergy or strict intolerance, or an excluded food', () => {
    const d = draft(
      input({
        eaters: [
          eater('m-a', {
            rules: PLAN_P,
            sensitivities: [
              { id: 'gluten', level: 'allergy' },
              { id: 'lactose', level: 'strict' },
            ],
            excludedFoodIds: ['f-apple'],
          }),
          eater('m-b'),
        ],
      }),
    );
    const foods = foodsOf(mealsOf(d, 'm-a'));
    expect(foods).not.toContain('f-bread');
    expect(foods).not.toContain('f-apple');
    // Lactose matches milk: every dairy option goes, so breakfast shows a dairy gap for 031.
    for (const f of ['f-yogurt', 'f-milk', 'f-cheese']) expect(foods).not.toContain(f);
    const b = mealsOf(d, 'm-a').find((m) => m.slot === 'breakfast');
    expect(b?.fit).toBe('gaps');
    expect(b?.why).toContain('components');
    expect(b?.gaps.length).toBe(1);
  });

  it('fails closed on foods with no allergen entry or no food id', () => {
    const plan: PlanRulesContent = {
      ...PLAN_P,
      groups: PLAN_P.groups.map((g) =>
        g.id === 'fruta'
          ? {
              ...g,
              equivalents: [
                { food: 'Fruta X', grams: 100, foodId: 'f-x' },
                { food: 'Fruta da época', grams: 150 },
              ],
            }
          : g,
      ),
    };
    const cats = { ...CATS, 'f-x': 'fruit' } as const;
    const free = draft(
      input({ categoryOfFood: cats, eaters: [eater('m-a', { rules: plan }), eater('m-b')] }),
    );
    const snack = mealsOf(free, 'm-a').filter((m) => m.slot === 'afternoonSnack');
    expect(snack.some((m) => m.items[0]?.foodId === null && m.fit === 'unverified')).toBe(true);
    const careful = draft(
      input({
        categoryOfFood: cats,
        eaters: [
          eater('m-a', { rules: plan, sensitivities: [{ id: 'celery', level: 'strict' }] }),
          eater('m-b'),
        ],
      }),
    );
    for (const m of mealsOf(careful, 'm-a').filter((x) => x.slot === 'afternoonSnack')) {
      // Nothing safe to offer: unfilled, with the whole slot as a gap.
      expect(m).toMatchObject({ items: [], fit: 'gaps', unfilled: 'noEligibleRecipe', why: [] });
      expect(m.gaps.length).toBe(1);
    }
  });

  it('caps smallOk dishes per week across shared and personal meals', () => {
    const inp = input({
      eaters: [
        eater('m-a', {
          rules: PLAN_P,
          sensitivities: [{ id: 'milk', level: 'smallOk' }],
          smallOkWeeklyCap: 1,
        }),
        eater('m-b'),
      ],
    });
    const ms = mealsOf(draft(inp), 'm-a');
    const hits = ms.filter((m) =>
      m.items.some((i) => ['f-yogurt', 'f-milk', 'f-cheese'].includes(i.foodId ?? '')),
    );
    expect(hits).toHaveLength(1);
  });

  it('prefers a known recipe tagged for the slot that fits, at most twice a week', () => {
    const recipes = [
      breakfast('r-bk1'),
      breakfast('r-new', { known: false }),
      breakfast('r-snack', { tags: ['snack'] }),
      breakfast('r-slow', { totalMinutes: 45 }),
      breakfast('r-oven', { equipment: ['grill'] }),
      breakfast('r-big', {
        servings: 1,
        ingredients: [{ key: 'a', foodId: 'f-rice', grams: 900 }],
      }),
    ];
    const ms = mealsOf(draft(input({ recipes })), 'm-a').filter((m) => m.slot === 'breakfast');
    const used = ms.map((m) => m.recipeId).filter((x) => x !== null);
    expect(used).toEqual(['r-bk1', 'r-bk1']);
    const r = ms.find((m) => m.recipeId === 'r-bk1');
    expect(r).toMatchObject({ scale: 1, items: [], fit: 'within', gaps: [] });
    expect(r?.why).toEqual(['fitsSlot', 'known']);
  });

  it('never picks a recipe that hits a hard sensitivity or is blocked', () => {
    const recipes = [breakfast('r-bk1'), breakfast('r-bk2', { contains: [] })];
    const ms = mealsOf(
      draft(
        input({
          recipes,
          eaters: [
            eater('m-a', {
              rules: PLAN_P,
              sensitivities: [{ id: 'gluten', level: 'allergy' }],
              blocked: ['r-bk2'],
            }),
            eater('m-b'),
          ],
        }),
      ),
      'm-a',
    );
    expect(ms.every((m) => m.recipeId === null)).toBe(true);
  });

  it('keeps group count max rules hard and counts the plan’s lunch portions as the baseline', () => {
    const plan = withRule(
      {
        ...PLAN_P,
        slots: PLAN_P.slots.map((s) =>
          s.kind === 'lunch'
            ? { ...s, exchanges: [...s.exchanges, { groupId: 'fruta', portions: 1 }] }
            : s,
        ),
      },
      {
        kind: 'count',
        id: 'fruta-dia',
        subject: { type: 'group', id: 'fruta' },
        per: 'day',
        max: 2,
        text: 'Fruta no máximo 2 por dia',
      },
    );
    // Monday lunch at home (fruit baseline 1); other days out.
    const inp = input({
      eaters: [eater('m-a', { rules: plan }), eater('m-b')],
      recipes: [
        recipe('r-001', {
          ingredients: [
            { key: 'a', foodId: 'f-rice', grams: 400 },
            { key: 'b', foodId: 'f-fish', grams: 240 },
            { key: 'c', foodId: 'f-oil', grams: 20 },
            { key: 'd', foodId: 'f-apple', grams: 300 },
          ],
        }),
      ],
      days: days(['m-a', 'm-b'], (i) => ({
        lunch: { diners: i === 0 ? ['m-a'] : [] },
        dinner: { diners: [] },
      })),
    });
    const d = draft(inp);
    expect(d.meals.find((m) => m.date === '2027-01-04' && m.meal === 'lunch')?.recipeId).toBe(
      'r-001',
    );
    const fruit = (date: string) =>
      mealsOf(d, 'm-a')
        .filter((m) => m.date === date)
        .flatMap((m) => m.items.filter((i) => i.groupId === 'fruta')).length;
    expect(fruit('2027-01-04')).toBe(1);
    expect(fruit('2027-01-05')).toBe(2);
    const snack = mealsOf(d, 'm-a').find(
      (m) => m.date === '2027-01-04' && m.slot === 'afternoonSnack',
    );
    expect(snack?.items).toEqual([]);
  });

  it('reports unmet group min rules privately as ruleShort and ranks toward them', () => {
    const plan = withRule(PLAN_P, {
      kind: 'count',
      id: 'fruta-min',
      subject: { type: 'group', id: 'fruta' },
      per: 'day',
      min: 3,
      text: 'Pelo menos 3 frutas por dia',
    });
    const d = draft(input({ eaters: [eater('m-a', { rules: plan }), eater('m-b')] }));
    expect(d.personal['m-a']?.ruleShort).toContain('fruta-min');
    const withFruit = mealsOf(d, 'm-a').filter((m) => m.items.some((i) => i.groupId === 'fruta'));
    expect(withFruit.length).toBeGreaterThan(0);
    for (const m of withFruit) expect(m.why).toContain('ruleProgress');
  });

  it('counts personal recipes toward tag max rules together with shared meals', () => {
    const plan = withRule(PLAN_P, {
      kind: 'count',
      id: 'frito-semana',
      subject: { type: 'tag', id: 'fried' },
      per: 'week',
      max: 1,
      text: 'Fritos 1 vez por semana',
    });
    const recipes = [
      breakfast('r-f1', { tags: ['breakfast', 'fried'] }),
      breakfast('r-f2', { tags: ['breakfast', 'fried'] }),
    ];
    const ms = mealsOf(
      draft(input({ recipes, eaters: [eater('m-a', { rules: plan }), eater('m-b')] })),
      'm-a',
    );
    expect(ms.filter((m) => m.recipeId !== null)).toHaveLength(1);
  });
});

describe("personal cells rank by the eater's own taste only (028e, ADR-110)", () => {
  const recipes = ['r-b1', 'r-b2', 'r-b3', 'r-b4'].map((id) => breakfast(id));
  const people = (bTaste?: Record<string, number>) => [
    eater('m-a', { personalSlots: ['breakfast'] }),
    eater('m-b', { personalSlots: [], ...(bTaste ? { affinity: bTaste } : {}) }),
  ];

  it("the household mean and B's own taste never change A's personal picks", () => {
    for (const seed of [1, 2, 3, 99]) {
      const base = mealsOf(draft(input({ recipes, seed, eaters: people() })), 'm-a');
      for (const aff of [0.25, 0.5, 1]) {
        const d = draft(
          input({ recipes, seed, affinity: { 'r-b3': aff }, eaters: people({ 'r-b3': aff }) }),
        );
        expect(mealsOf(d, 'm-a')).toEqual(base);
      }
    }
  });

  it("A's own love steers A's personal picks and reads as favourite", () => {
    const d = draft(
      input({
        recipes,
        eaters: [
          eater('m-a', { personalSlots: ['breakfast'], affinity: { 'r-b3': 1 } }),
          eater('m-b', { personalSlots: [] }),
        ],
      }),
    );
    const ms = mealsOf(d, 'm-a');
    expect(ms.filter((m) => m.recipeId === 'r-b3')).toHaveLength(2);
    expect(ms.find((m) => m.recipeId === 'r-b3')?.why).toContain('favourite');
  });
});

describe('personal slots without a plan (030b, ADR-041)', () => {
  const snack = (id: string, o: Partial<PlannerRecipe> = {}) =>
    breakfast(id, { tags: ['snack'], ...o });

  it('plans the default slots from known tagged recipes at the usual portion, no targets', () => {
    const recipes = [
      breakfast('r-b1'),
      breakfast('r-b2'),
      breakfast('r-b3'),
      breakfast('r-b4'),
      snack('r-s1'),
    ];
    const d = draft(
      input({
        recipes,
        eaters: [eater('m-a', { rules: PLAN_P }), eater('m-b', { affinity: { 'r-b3': 1 } })],
      }),
    );
    const ms = mealsOf(d, 'm-b');
    expect(ms.map((m) => m.slot)).toEqual(
      Array.from({ length: 7 }, () => ['breakfast', 'afternoonSnack'] as const).flat(),
    );
    for (const m of ms) {
      expect(m.fit).toBeNull();
      expect(m.scale).toBe(1);
      expect(m.items).toEqual([]);
      expect(m.gaps).toEqual([]);
      expect(m.recipeId).not.toBeNull();
    }
    const b = ms.filter((m) => m.slot === 'breakfast').map((m) => m.recipeId);
    expect(b.filter((x) => x === 'r-b3')).toHaveLength(2);
    expect(ms.find((m) => m.recipeId === 'r-b3')?.why).toEqual(['known', 'favourite']);
    expect(d.personal['m-b']?.servings).toEqual([]);
    expect(d.personal['m-b']?.ruleShort).toEqual([]);
  });

  it('follows the person’s own slots and leaves a slot unfilled when nothing fits', () => {
    const none = draft(
      input({ eaters: [eater('m-a', { rules: PLAN_P }), eater('m-b', { personalSlots: [] })] }),
    );
    expect(mealsOf(none, 'm-b')).toEqual([]);
    const d = draft(
      input({
        recipes: [breakfast('r-b1', { contains: ['fish'] })],
        eaters: [
          eater('m-a', { rules: PLAN_P }),
          eater('m-b', {
            personalSlots: ['supper', 'breakfast'],
            sensitivities: [{ id: 'fish', level: 'allergy' }],
          }),
        ],
      }),
    );
    const ms = mealsOf(d, 'm-b');
    expect(ms.slice(0, 2).map((m) => m.slot)).toEqual(['breakfast', 'supper']);
    for (const m of ms)
      expect(m).toMatchObject({ recipeId: null, unfilled: 'noEligibleRecipe', why: [] });
  });

  it('relaxes variety when the repertoire is small, and keeps the smallOk cap hard', () => {
    const d = draft(
      input({
        recipes: [breakfast('r-b1')],
        eaters: [
          eater('m-a', { rules: PLAN_P }),
          eater('m-b', {
            personalSlots: ['breakfast'],
            sensitivities: [{ id: 'milk', level: 'smallOk' }],
          }),
        ],
      }),
    );
    // Default cap: 2 a week.
    const ms = mealsOf(d, 'm-b');
    expect(ms.filter((m) => m.recipeId === 'r-b1')).toHaveLength(2);
    const e = draft(
      input({
        recipes: [breakfast('r-b1', { contains: [] })],
        eaters: [eater('m-a'), eater('m-b', { personalSlots: ['breakfast'] })],
      }),
    );
    const all = mealsOf(e, 'm-b');
    expect(all.every((m) => m.recipeId === 'r-b1')).toBe(true);
    expect(all.filter((m) => m.why.includes('relaxedVariety'))).toHaveLength(5);
  });
});

describe('personal planning is independent and private', () => {
  it('never changes the shared meals', () => {
    const recipes = [
      ...Array.from({ length: 10 }, (_, i) => recipe(`r-${String(i).padStart(3, '0')}`)),
      breakfast('r-bk'),
    ];
    const a = draft(input({ recipes }, true));
    const b = draft(
      input(
        {
          recipes,
          eaters: [eater('m-a', { rules: PLAN_P }), eater('m-b', { personalSlots: [] })],
        },
        true,
      ),
    );
    expect(mealsOf(a, 'm-b').length).toBeGreaterThan(0);
    expect(mealsOf(b, 'm-b')).toEqual([]);
    expect(b.meals).toEqual(a.meals);
    expect(b.stats).toEqual(a.stats);
  });

  it('one member’s personal meals do not depend on the other member’s data', () => {
    const recipes = [breakfast('r-b1'), breakfast('r-b2', { contains: [] })];
    const others: Eater[] = [
      eater('m-b'),
      eater('m-b', {
        rules: PLAN_P,
        sensitivities: [{ id: 'gluten', level: 'allergy' }],
        personalSlots: ['supper'],
      }),
    ];
    const runs = others.map((o) =>
      mealsOf(draft(input({ recipes, eaters: [eater('m-a', { rules: PLAN_P }), o] })), 'm-a'),
    );
    expect(runs[1]).toEqual(runs[0]);
    for (const m of runs[0] ?? []) expect(m.key.endsWith(':m-a')).toBe(true);
  });

  it('is deterministic and independent of recipe order', () => {
    const recipes = [breakfast('r-b1'), breakfast('r-b2'), breakfast('r-b3', { contains: [] })];
    const a = draft(input({ recipes, seed: 7 }));
    const b = draft(input({ recipes: [...recipes].reverse(), seed: 7 }));
    expect(b.personal).toEqual(a.personal);
  });
});

describe('checkPersonal (030b gate for personal meals)', () => {
  const base = () => {
    const inp = input({
      recipes: [breakfast('r-bk1'), breakfast('r-bk2', { tags: ['breakfast', 'fried'] })],
    });
    const d = draft(inp);
    return { inp, d, ms: mealsOf(d, 'm-a') as readonly CheckedPersonalMeal[] };
  };
  const codes = (
    inp: PlannerInput,
    d: WeekPlanDraft,
    ms: readonly CheckedPersonalMeal[],
    id = 'm-a',
  ) => checkPersonal(d, ms, id, inp).map((v) => v.code);
  const swap = (ms: readonly CheckedPersonalMeal[], i: number, o: Partial<CheckedPersonalMeal>) =>
    ms.map((m, j) => (j === i ? { ...m, ...o } : m));
  const firstItems = (ms: readonly CheckedPersonalMeal[]) =>
    ms.findIndex((m) => m.slot === 'breakfast' && m.items.length === 3);

  it('accepts generated meals and an empty list', () => {
    const { inp, d, ms } = base();
    expect(checkPersonal(d, ms, 'm-a', inp)).toEqual([]);
    expect(checkPersonal(d, [], 'm-a', inp)).toEqual([]);
  });

  it('flags keys that are not this person’s slots, and duplicates', () => {
    const { inp, d, ms } = base();
    const m0 = ms[0];
    if (!m0) throw new Error('no meal');
    expect(codes(inp, d, [{ ...m0, key: personalKey(m0.date, m0.slot, 'm-b') }])).toEqual([
      'badSlot',
    ]);
    expect(codes(inp, d, [m0, m0])).toEqual(['badSlot']);
    expect(
      codes(inp, d, [{ ...m0, slot: 'supper', key: personalKey(m0.date, 'supper', 'm-a') }]),
    ).toEqual(['badSlot']);
    expect(codes(inp, d, [{ ...m0, date: '2027-01-05' }])).toEqual(['badSlot']);
    expect(codes(inp, d, ms, 'm-x')).toEqual(ms.map(() => 'badSlot'));
  });

  it('flags unknown recipes, untagged recipes, off-grid scales and bad items', () => {
    const { inp, d, ms } = base();
    const i = firstItems(ms);
    expect(codes(inp, d, swap(ms, i, { recipeId: 'r-zzz', items: [] }))).toEqual(['badItem']);
    expect(codes(inp, d, swap(ms, 1, { recipeId: 'r-bk1', items: [] }))).toEqual(['badItem']);
    expect(codes(inp, d, swap(ms, i, { scale: 1.1 }))).toEqual(['badItem']);
    const items = ms[i]?.items ?? [];
    const bad = (o: object) =>
      swap(ms, i, { items: [{ ...items[0], ...o } as never, ...items.slice(1)] });
    expect(codes(inp, d, bad({ groupId: 'nope' }))).toEqual(['badItem']);
    expect(codes(inp, d, bad({ equivalent: 9 }))).toEqual(['badItem']);
    expect(codes(inp, d, bad({ foodId: 'f-other' }))).toEqual(['badItem']);
    expect(codes(inp, d, bad({ portions: 0 }))).toEqual(['badItem']);
    expect(codes(inp, d, bad({ portions: Number.NaN }))).toEqual(['badItem']);
    // The equivalent is an integer index, never a property name or a fraction.
    expect(codes(inp, d, bad({ equivalent: 'length', foodId: null }))).toEqual(['badItem']);
    expect(codes(inp, d, bad({ equivalent: -1 }))).toEqual(['badItem']);
    expect(codes(inp, d, bad({ equivalent: 0.5 }))).toEqual(['badItem']);
  });

  it('flags items whose grams are not portions times the equivalent’s grams', () => {
    const { inp, d, ms } = base();
    const i = firstItems(ms);
    const items = ms[i]?.items ?? [];
    const it0 = items[0];
    if (!it0) throw new Error('no item');
    const bad = (grams: number) => swap(ms, i, { items: [{ ...it0, grams }, ...items.slice(1)] });
    expect(codes(inp, d, bad(it0.grams))).toEqual([]);
    for (const g of [1e9, 5, it0.grams + 1, Number.NaN, Number.POSITIVE_INFINITY, -it0.grams])
      expect(codes(inp, d, bad(g))).toEqual(['badItem']);
  });

  it('flags items of groups the slot does not prescribe, and more items than exchanges', () => {
    const { inp, d, ms } = base();
    const s = ms.findIndex((m) => m.slot === 'afternoonSnack' && m.items.length === 1);
    const cereal = ms[firstItems(ms)]?.items.find((x) => x.groupId === 'cereais');
    const fruit = ms[s]?.items[0];
    if (!cereal || !fruit) throw new Error('no items');
    expect(codes(inp, d, swap(ms, s, { items: [cereal] }))).toEqual(['badItem']);
    expect(codes(inp, d, swap(ms, s, { items: [fruit, fruit] }))).toEqual(['badItem']);
  });

  it('judges groups no bucket covers against the slot’s own band (plan maximums)', () => {
    const plan: PlanRulesContent = {
      ...PLAN_P,
      groups: [
        ...PLAN_P.groups,
        {
          id: 'extras',
          name: 'Extras',
          equivalents: [{ food: 'Doce', grams: 20, foodId: 'f-sweet' }],
        },
      ],
      slots: PLAN_P.slots.map((sl) =>
        sl.kind === 'afternoonSnack'
          ? { ...sl, exchanges: [...sl.exchanges, { groupId: 'extras', portions: 1 }] }
          : sl,
      ),
    };
    const inp = input({
      categoryOfFood: { ...CATS, 'f-sweet': 'other' },
      containsOfFood: { ...CONTAINS, 'f-sweet': [] },
      eaters: [eater('m-a', { rules: plan }), eater('m-b')],
    });
    const d = draft(inp);
    const ms = mealsOf(d, 'm-a') as readonly CheckedPersonalMeal[];
    const s = ms.findIndex((m) => m.slot === 'afternoonSnack');
    const fruit = ms[s]?.items.find((x) => x.groupId === 'fruta');
    if (!fruit) throw new Error('no fruit');
    const sweet = (portions: number) => ({
      groupId: 'extras',
      equivalent: 0,
      foodId: 'f-sweet',
      portions,
      grams: portions * 20,
    });
    expect(codes(inp, d, swap(ms, s, { items: [fruit, sweet(1)] }))).toEqual([]);
    expect(codes(inp, d, swap(ms, s, { items: [fruit, sweet(20)] }))).toEqual(['excess']);
    expect(codes(inp, d, swap(ms, s, { items: [sweet(1), sweet(1)] }))).toEqual(['excess']);
  });

  it('flags excess, sensitivities, excluded foods, blocked recipes and caps per member', () => {
    const { inp, d, ms } = base();
    const i = firstItems(ms);
    const items = ms[i]?.items ?? [];
    expect(
      codes(
        inp,
        d,
        swap(ms, i, {
          items: items.map((x, j) =>
            j === 0 ? { ...x, portions: 3, grams: (x.grams / x.portions) * 3 } : x,
          ),
        }),
      ),
    ).toEqual(['excess']);
    const allergic = {
      ...inp,
      eaters: [
        eater('m-a', { rules: PLAN_P, sensitivities: [{ id: 'milk', level: 'allergy' }] }),
        eater('m-b'),
      ],
    };
    const milky = ms.map((m) => ({
      ...m,
      recipeId: null,
      items: m.items.filter((x) => x.groupId !== 'laticinios'),
    }));
    const withMilk = swap(milky, i, {
      items: [{ groupId: 'laticinios', equivalent: 1, foodId: 'f-milk', portions: 1, grams: 200 }],
    });
    expect(codes(allergic, d, withMilk)).toEqual(['sensitivity']);
    const excluded = {
      ...inp,
      eaters: [eater('m-a', { rules: PLAN_P, excludedFoodIds: ['f-milk'] }), eater('m-b')],
    };
    expect(codes(excluded, d, withMilk)).toEqual(['excluded']);
    const blocked = {
      ...inp,
      eaters: [eater('m-a', { rules: PLAN_P, blocked: ['r-bk1'] }), eater('m-b')],
    };
    expect(codes(blocked, d, swap(milky, i, { recipeId: 'r-bk1', items: [] }))).toEqual([
      'blocked',
    ]);
    const capped = {
      ...inp,
      eaters: [
        eater('m-a', {
          rules: PLAN_P,
          sensitivities: [{ id: 'milk', level: 'smallOk' }],
          smallOkWeeklyCap: 0,
        }),
        eater('m-b'),
      ],
    };
    expect(codes(capped, d, withMilk)).toEqual(['smallOkCap']);
    // PLAN's own rule: fried dishes at most once a week.
    const rules = inp;
    const twice = swap(swap(milky, 0, { recipeId: 'r-bk2', items: [] }), 2, {
      recipeId: 'r-bk2',
      items: [],
    });
    expect(checkPersonal(d, twice, 'm-a', rules)).toEqual([
      { code: 'ruleMax', key: twice[2]?.key, ruleId: 'fritos-semana' },
    ]);
  });

  it('flags a personal recipe that is too slow or needs equipment the household lacks', () => {
    const inp = input({
      recipes: [
        breakfast('r-bk1'),
        breakfast('r-slow', { known: false, totalMinutes: 120 }),
        breakfast('r-fryer', { known: false, equipment: ['airFryer'] }),
      ],
    });
    const d = draft(inp);
    const ms = mealsOf(d, 'm-a') as readonly CheckedPersonalMeal[];
    const i = firstItems(ms) >= 0 ? firstItems(ms) : ms.findIndex((m) => m.slot === 'breakfast');
    const at = (recipeId: string) => swap(ms, i, { recipeId, scale: 1, items: [] });
    expect(codes(inp, d, at('r-bk1'))).toEqual([]);
    expect(codes(inp, d, at('r-slow'))).toEqual(['badItem']);
    expect(codes(inp, d, at('r-fryer'))).toEqual(['badItem']);
  });

  it('never accepts an unmeasured recipe scaled up past its fit', () => {
    const unmeasured = breakfast('r-unm', {
      known: false,
      ingredients: [{ key: 'a', foodId: 'f-cheese' }],
    });
    const inp = input({ recipes: [unmeasured] });
    const d = draft(inp);
    const ms = (mealsOf(d, 'm-a') as readonly CheckedPersonalMeal[]).map((m) =>
      m.slot === 'breakfast' ? { ...m, recipeId: 'r-unm', items: [], scale: 3 } : m,
    );
    const bks = ms.filter((m) => m.slot === 'breakfast').length;
    expect(bks).toBe(7);
    expect(codes(inp, d, ms)).toEqual(ms.filter((m) => m.slot === 'breakfast').map(() => 'excess'));
    expect(
      codes(
        inp,
        d,
        ms.map((m) => ({ ...m, scale: 1 })),
      ),
    ).toEqual([]);
    expect(
      codes(
        inp,
        d,
        ms.map((m) => ({ ...m, scale: 0.5 })),
      ),
    ).toEqual([]);
  });

  it('a person without a plan may not carry plan items', () => {
    const inp = input({ recipes: [breakfast('r-bk1', { tags: ['breakfast', 'snack'] })] });
    const d = draft(inp);
    const ms = mealsOf(d, 'm-b');
    expect(checkPersonal(d, ms, 'm-b', inp)).toEqual([]);
    expect(
      codes(
        inp,
        d,
        swap(ms, 0, {
          items: [{ groupId: 'fruta', equivalent: 0, foodId: 'f-apple', portions: 1, grams: 150 }],
        }),
        'm-b',
      ),
    ).toEqual(['badItem']);
  });
});

describe('checkAll (the full write gate: shared plus every eater’s personal meals)', () => {
  const lunches = (d: WeekPlanDraft) => {
    const sources = new Set(d.meals.map((m) => m.leftoverOf));
    return d.meals.filter(
      (m) =>
        m.kind === 'shared' &&
        m.meal === 'lunch' &&
        m.leftoverOf === null &&
        !sources.has(m.key) &&
        m.recipeId !== null,
    );
  };
  const patch = (d: WeekPlanDraft, keys: readonly string[], recipeId: string) =>
    d.meals.map((m) => (keys.includes(m.key) ? { ...m, recipeId, leftoverOf: null } : m));
  const stored = (d: WeekPlanDraft) =>
    Object.fromEntries(Object.entries(d.personal).map(([id, p]) => [id, p.meals]));

  it('rejects a shared patch that breaks a member’s smallOk cap through their personal meals', () => {
    const inp = input(
      {
        eaters: [
          eater('m-a', {
            rules: PLAN_P,
            sensitivities: [{ id: 'milk', level: 'smallOk' }],
            smallOkWeeklyCap: 2,
          }),
          eater('m-b'),
        ],
        recipes: [recipe('r-001')],
      },
      true,
    );
    const d = draft(inp);
    expect(isWeekValid(checkAll(d, stored(d), inp))).toBe(true);
    const milky = { ...inp, recipes: [...inp.recipes, recipe('r-milk', { contains: ['milk'] })] };
    const keys = lunches(d)
      .slice(0, 2)
      .map((m) => m.key);
    expect(keys).toHaveLength(2);
    const week = { meals: patch(d, keys, 'r-milk') };
    // The shared gate alone accepts it: only the personal meals push m-a over the cap.
    expect(isWeekValid(checkWeek(week, milky))).toBe(true);
    const all = checkAll(week, stored(d), milky);
    expect(isWeekValid(all)).toBe(false);
    expect(all.shared).toEqual([]);
    expect(all.personal['m-a']?.map((v) => v.code)).toContain('smallOkCap');
    expect(all.personal['m-b']).toBeUndefined();
  });

  it('rejects a shared patch that breaks a tag max rule through personal meals', () => {
    const inp = input(
      { recipes: [recipe('r-001'), breakfast('r-fried', { tags: ['breakfast', 'fried'] })] },
      true,
    );
    const d = draft(inp);
    const mine = mealsOf(d, 'm-a');
    expect(mine.filter((m) => m.recipeId === 'r-fried')).toHaveLength(1);
    const fried = {
      ...inp,
      recipes: [...inp.recipes, recipe('r-fish-fried', { tags: ['fried'] })],
    };
    const key = lunches(d)[0]?.key ?? '';
    const week = { meals: patch(d, [key], 'r-fish-fried') };
    expect(isWeekValid(checkWeek(week, fried))).toBe(true);
    const all = checkAll(week, stored(d), fried);
    expect(all.personal['m-a']).toEqual([
      expect.objectContaining({ code: 'ruleMax', ruleId: 'fritos-semana' }),
    ]);
  });

  it('checks members with no stored personal meals and unknown members', () => {
    const inp = input();
    const d = draft(inp);
    // m-b has no plan and the default no-plan slots: a missing entry is never "valid" (see below).
    const none = { 'm-a': [], 'm-b': [] };
    expect(checkAll(d, none, inp)).toEqual({ shared: [], personal: {} });
    const m0 = mealsOf(d, 'm-a')[0];
    if (!m0) throw new Error('no meal');
    expect(checkAll(d, { ...none, 'm-x': [m0] }, inp).personal).toEqual({
      'm-x': [{ code: 'badSlot', key: m0.key }],
    });
  });
  it('fails closed: an eater with personal slots and no stored entry is missingPersonal', () => {
    const inp = input();
    const d = draft(inp);
    const all = stored(d);
    const withoutA = Object.fromEntries(Object.entries(all).filter(([id]) => id !== 'm-a'));
    for (const missing of [withoutA, { ...all, 'm-a': undefined as never }]) {
      const r = checkAll(d, missing, inp);
      expect(isWeekValid(r)).toBe(false);
      expect(r.personal['m-a']).toEqual([{ code: 'missingPersonal', key: 'm-a' }]);
      expect(r.personal['m-b']).toBeUndefined();
    }
    expect(isWeekValid(checkAll(d, {}, inp))).toBe(false);
    expect(Object.keys(checkAll(d, {}, inp).personal).sort()).toEqual(['m-a', 'm-b']);
    // An explicit empty list is "none stored", not missing.
    expect(isWeekValid(checkAll(d, { 'm-a': [], 'm-b': [] }, inp))).toBe(true);
  });

  it('property: omitting any eater’s stored meals is never valid', () => {
    fc.assert(
      fc.property(
        fc.subarray(['m-a', 'm-b'], { minLength: 1 }),
        fc.integer({ min: 0, max: 0xffff }),
        (omit, seed) => {
          const inp = input({ seed, recipes: [recipe('r-001')] }, true);
          const d = draft(inp);
          const partial = Object.fromEntries(
            Object.entries(stored(d)).filter(([id]) => !omit.includes(id)),
          );
          const r = checkAll(d, partial, inp);
          expect(isWeekValid(r)).toBe(false);
          for (const id of omit)
            expect(r.personal[id]).toContainEqual({ code: 'missingPersonal', key: id });
        },
      ),
      { seed: 3306, numRuns: 30 },
    );
  });

  it('property: a shared patch it accepts never exceeds a member’s smallOk cap or tag max', () => {
    const seen = { accepted: 0, personalOnly: 0 };
    fc.assert(
      fc.property(
        fc.record({
          cap: fc.integer({ min: 0, max: 4 }),
          level: fc.constantFrom(...SENSITIVITY_LEVELS),
          bkContains: fc.subarray(['milk', 'gluten'] as const),
          bkFried: fc.boolean(),
          patchMilk: fc.boolean(),
          patchFried: fc.boolean(),
          cells: fc.uniqueArray(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 3 }),
          seed: fc.integer({ min: 0, max: 0xffff }),
        }),
        (o) => {
          const inp = input(
            {
              seed: o.seed,
              eaters: [
                eater('m-a', {
                  rules: PLAN_P,
                  sensitivities: [{ id: 'milk', level: o.level }],
                  smallOkWeeklyCap: o.cap,
                }),
                eater('m-b'),
              ],
              recipes: [
                recipe('r-001'),
                breakfast('r-bk', {
                  contains: o.bkContains,
                  tags: o.bkFried ? ['breakfast', 'fried'] : ['breakfast'],
                }),
              ],
            },
            true,
          );
          const d = draft(inp);
          const patched = recipe('r-patch', {
            contains: o.patchMilk ? ['milk'] : [],
            tags: o.patchFried ? ['packable', 'fried'] : ['packable'],
          });
          const withPatch = { ...inp, recipes: [...inp.recipes, patched] };
          const all = lunches(d);
          const keys = o.cells.flatMap((i) => (all[i] ? [all[i].key] : []));
          const week = { meals: patch(d, keys, 'r-patch') };
          if (!isWeekValid(checkAll(week, stored(d), withPatch))) {
            if (isWeekValid(checkWeek(week, withPatch))) seen.personalOnly += 1;
            return;
          }
          seen.accepted += 1;
          // Independent count over everything m-a eats: shared meals plus personal meals.
          const recipes = new Map(withPatch.recipes.map((r) => [r.id, r]));
          const dishes = [
            ...week.meals
              .filter((m) => m.eaters.includes('m-a'))
              .map((m) => ({
                r: m.recipeId === null ? undefined : recipes.get(m.recipeId),
                foods: [] as string[],
              })),
            ...mealsOf(d, 'm-a').map((m) => ({
              r: m.recipeId === null ? undefined : recipes.get(m.recipeId),
              foods: m.items.map((i) => i.foodId ?? ''),
            })),
          ];
          const milky = (c: readonly string[]) => c.includes('milk') || c.includes('lactose');
          const contains = CONTAINS as Readonly<Record<string, readonly string[]>>;
          const smallOk = dishes.filter(
            (x) =>
              milky(x.r?.contains ?? []) || x.foods.some((f) => milky(contains[f] ?? ['milk'])),
          ).length;
          if (o.level === 'smallOk') expect(smallOk).toBeLessThanOrEqual(o.cap);
          // PLAN's `fritos-semana`: at most one fried dish a week.
          expect(dishes.filter((x) => x.r?.tags.includes('fried')).length).toBeLessThanOrEqual(1);
        },
      ),
      { seed: 3305, numRuns: 150 },
    );
    expect(seen.accepted).toBeGreaterThan(20);
    expect(seen.personalOnly).toBeGreaterThan(5);
  }, 60_000);
});

describe('purity (AC8): checkPersonal and checkAll', () => {
  const inp = input({ recipes: [recipe('r-001'), recipe('r-002', { tags: ['packable'] })] }, true);
  const d = draft(inp);
  const stored = Object.fromEntries(Object.entries(d.personal).map(([id, p]) => [id, p.meals]));
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

  it('does not mutate deep-frozen input and is deterministic across runs', () => {
    const fInp = deepFreeze(clone(inp));
    const fWeek = deepFreeze({ meals: clone(d.meals) });
    const fStored = deepFreeze(clone(stored));
    const fMeals = fStored['m-a'] ?? [];
    const before = JSON.stringify([fInp, fWeek, fStored]);
    const p1 = checkPersonal(fWeek, fMeals, 'm-a', fInp);
    const a1 = checkAll(fWeek, fStored, fInp);
    for (let i = 0; i < 3; i++) {
      expect(checkPersonal(fWeek, fMeals, 'm-a', fInp)).toEqual(p1);
      expect(checkAll(fWeek, fStored, fInp)).toEqual(a1);
    }
    expect(JSON.stringify([fInp, fWeek, fStored])).toBe(before);
  });

  it('is invariant to the order of recipes', () => {
    const rev = { ...inp, recipes: [...inp.recipes].reverse() };
    const bad = stored['m-a']?.map((m) => ({ ...m, recipeId: 'r-001', scale: 0.8 })) ?? [];
    for (const meals of [stored['m-a'] ?? [], bad])
      expect(checkPersonal(d, meals, 'm-a', rev)).toEqual(checkPersonal(d, meals, 'm-a', inp));
    expect(checkAll(d, stored, rev)).toEqual(checkAll(d, stored, inp));
    expect(checkAll(d, { ...stored, 'm-a': bad }, rev)).toEqual(
      checkAll(d, { ...stored, 'm-a': bad }, inp),
    );
  });
});
