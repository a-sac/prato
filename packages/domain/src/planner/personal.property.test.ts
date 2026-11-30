import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { eaterArb, plannerInputArb } from '../../test/arbitraries/planner';
import { slotsFor } from '../plan-rules/tolerance';
import { SENSITIVITIES, type Sensitivity } from '../sensitivities';
import { NO_PLAN_SLOTS_DEFAULT, PERSONAL_LIMITS, SMALL_OK_WEEKLY_CAP_DEFAULT } from './bounds';
import { generateWeek } from './generate';
import { checkPersonal, PERSONAL_SLOT_TAG } from './personal';
import { PERSONAL_SLOTS, type Eater, type PlannerInput, type WeekPlanDraft } from './types';

const run = (inp: PlannerInput): WeekPlanDraft => {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(`invalid input: ${JSON.stringify(r.issues)}`);
  return r.value;
};

/** Recipe `contains` values that hit a sensitivity (lactose also matches milk; ADR-042). */
const hits = (s: Sensitivity): readonly Sensitivity[] =>
  s === 'lactose' ? ['lactose', 'milk'] : [s];
const level = (e: Eater, lv: 'hard' | 'smallOk') =>
  new Set(
    e.sensitivities
      .filter((s) => (lv === 'hard' ? s.level !== 'smallOk' : s.level === 'smallOk'))
      .flatMap((s) => hits(s.id)),
  );
const foodContains = (inp: PlannerInput, id: string | null): readonly Sensitivity[] =>
  id !== null && Object.prototype.hasOwnProperty.call(inp.containsOfFood, id)
    ? (inp.containsOfFood[id] ?? SENSITIVITIES)
    : SENSITIVITIES;

/** Everyone out for lunch and dinner: the week is personal slots only. */
const allOut = (inp: PlannerInput): PlannerInput => ({
  ...inp,
  days: inp.days.map((d) => ({
    ...d,
    meals: {
      lunch: {
        ...d.meals.lunch,
        diners: [],
        lunchboxes: [],
        out: [...d.meals.lunch.diners, ...d.meals.lunch.lunchboxes, ...d.meals.lunch.out],
      },
      dinner: {
        ...d.meals.dinner,
        diners: [],
        lunchboxes: [],
        out: [...d.meals.dinner.diners, ...d.meals.dinner.lunchboxes, ...d.meals.dinner.out],
      },
    },
  })),
});

describe('personal slots (030b) properties', () => {
  it('S1: every generated personal week passes checkPersonal and the hard rules, independently checked', () => {
    const seen = { items: 0, recipes: 0, gaps: 0, relaxed: 0 };
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const d = run(inp);
        const recipes = new Map(inp.recipes.map((r) => [r.id, r]));
        for (const e of inp.eaters) {
          const mine = d.personal[e.memberId]?.meals ?? [];
          expect(checkPersonal(d, mine, e.memberId, inp)).toEqual([]);
          const hard = level(e, 'hard');
          const soft = level(e, 'smallOk');
          // Slots: the plan's personal slots per day type, or the person's own (default) slots.
          inp.days.forEach((day, i) => {
            const want = e.rules
              ? [...new Set(slotsFor(e.rules, e.dayTypes[i] ?? 'rest').map((s) => s.kind))].filter(
                  (k) => (PERSONAL_SLOTS as readonly string[]).includes(k),
                )
              : PERSONAL_SLOTS.filter((s) =>
                  (e.personalSlots ?? NO_PLAN_SLOTS_DEFAULT).includes(s),
                );
            expect(mine.filter((m) => m.date === day.date).map((m) => m.slot)).toEqual(want);
          });
          const uses = new Map<string, number>();
          let smallOk = d.meals.filter((m) => {
            const r = m.recipeId === null ? undefined : recipes.get(m.recipeId);
            return m.eaters.includes(e.memberId) && r?.contains.some((c) => soft.has(c));
          }).length;
          for (const m of mine) {
            if (m.items.length > 0) seen.items += 1;
            if (m.recipeId !== null) seen.recipes += 1;
            if (m.gaps.length > 0) seen.gaps += 1;
            if (m.why.includes('relaxedVariety')) seen.relaxed += 1;
            expect(m.key).toBe(`${m.date}:${m.slot}:${e.memberId}`);
            if (!e.rules) expect(m.items).toEqual([]);
            if (!e.rules) expect(m.fit).toBeNull();
            const r = m.recipeId === null ? undefined : recipes.get(m.recipeId);
            if (m.recipeId !== null) {
              expect(r?.known).toBe(true);
              expect(r?.tags).toContain(PERSONAL_SLOT_TAG[m.slot]);
              expect(r?.totalMinutes).toBeLessThanOrEqual(PERSONAL_LIMITS.maxMinutes);
              expect(r?.contains.some((c) => hard.has(c))).toBe(false);
              expect(e.blocked).not.toContain(m.recipeId);
              const n = (uses.get(m.recipeId) ?? 0) + 1;
              uses.set(m.recipeId, n);
              if (n > PERSONAL_LIMITS.maxUses) expect(m.why[0]).toBe('relaxedVariety');
            }
            for (const it of m.items) {
              expect(foodContains(inp, it.foodId).some((c) => hard.has(c))).toBe(false);
              if (it.foodId === null) expect(e.excludedFoodIds).toEqual([]);
              else expect(e.excludedFoodIds).not.toContain(it.foodId);
            }
            const so =
              (r?.contains.some((c) => soft.has(c)) ?? false) ||
              m.items.some((it) => foodContains(inp, it.foodId).some((c) => soft.has(c)));
            if (so) smallOk += 1;
            expect(m.why.length).toBeLessThanOrEqual(3);
          }
          expect(smallOk).toBeLessThanOrEqual(e.smallOkWeeklyCap ?? SMALL_OK_WEEKLY_CAP_DEFAULT);
        }
      }),
      { seed: 3301, numRuns: 200 },
    );
    // The generator reaches every kind of personal meal.
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(20);
  }, 60_000);

  it('S2: deterministic and independent of recipe order', () => {
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const a = run(inp);
        const b = run({ ...inp, recipes: [...inp.recipes].reverse() });
        expect(b.personal).toEqual(a.personal);
        expect(run(inp).personal).toEqual(a.personal);
      }),
      { seed: 3302, numRuns: 200 },
    );
  }, 60_000);

  it('S3: m-a’s personal meals never depend on m-b’s private data', () => {
    fc.assert(
      fc.property(
        plannerInputArb.filter((i) => i.eaters.length === 2).map(allOut),
        eaterArb('m-b'),
        (inp, other) => {
          const a = run(inp);
          const b = run({ ...inp, eaters: [inp.eaters[0] ?? other, other] });
          expect(b.personal['m-a']).toEqual(a.personal['m-a']);
          expect(JSON.stringify(b.meals)).toBe(JSON.stringify(a.meals));
        },
      ),
      { seed: 3303, numRuns: 200 },
    );
  }, 60_000);
});
