import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SENSITIVITIES } from '../sensitivities';
import { deepFreeze, markStrings } from '../../test/arbitraries/plan-rules';
import { days, plannerInputArb, recipe, validCase, weekOf } from '../../test/arbitraries/planner';
import { mealCells } from './cells';
import { checkWeek } from './check';
import { SHARED_VIOLATION_CODES, type CheckedMeal, type PlannerInput } from './types';
import { validatePlannerInput } from './validate';

const FAULTS = [
  'allergen',
  'excess',
  'eaters',
  'equipment',
  'minutes',
  'ruleMax',
  'leftover',
] as const;
type Fault = (typeof FAULTS)[number];

describe('checkWeek properties', () => {
  it('K1: a single injected fault yields exactly its code, in the right place', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 6 }),
        fc.constantFrom('lunch', 'dinner' as const),
        fc.constantFrom(...FAULTS),
        (day, meal, fault: Fault) => {
          const base = validCase();
          const date =
            base.week.find((m) => m.key.startsWith(`2027-01-${String(4 + day).padStart(2, '0')}`))
              ?.date ?? '';
          const key = `${date}:${meal}:shared:all`;
          const other = meal === 'lunch' ? 'r-001' : 'r-002';
          const extra = [
            recipe('r-milk', { ...pick(base.inp, other), id: 'r-milk', contains: ['milk'] }),
            recipe('r-big', { ingredients: [{ key: 'a', foodId: 'f-rice', grams: 5000 }] }),
            recipe('r-bimby', { ...pick(base.inp, other), id: 'r-bimby', equipment: ['bimby'] }),
            recipe('r-pasta-l', {
              ...pick(base.inp, 'r-001'),
              id: 'r-pasta-l',
              tags: ['packable', 'pasta'],
            }),
            recipe('r-pasta-d', { ...pick(base.inp, 'r-002'), id: 'r-pasta-d', tags: ['pasta'] }),
          ];
          let inp: PlannerInput = { ...base.inp, recipes: [...base.inp.recipes, ...extra] };
          let week: CheckedMeal[] = base.week;
          const at = (k: string, o: Partial<CheckedMeal>) => {
            week = week.map((m) => (m.key === k ? { ...m, ...o } : m));
          };
          const lunch = `${date}:lunch:shared:all`;
          const dinner = `${date}:dinner:shared:all`;
          let expected: { shared: string[]; personal: Record<string, string[]> };
          switch (fault) {
            case 'allergen':
              at(key, { recipeId: 'r-milk' });
              expected = {
                shared: [`notForEveryone@${key}`],
                personal: { 'm-b': [`sensitivity@${key}`] },
              };
              break;
            case 'excess':
              at(key, { recipeId: 'r-big' });
              expected = { shared: [], personal: { 'm-a': [`excess@${key}`] } };
              break;
            case 'eaters':
              at(key, { eaters: ['m-b'] });
              expected = { shared: [`wrongEaters@${key}`], personal: {} };
              break;
            case 'equipment':
              at(key, { recipeId: 'r-bimby' });
              expected = { shared: [`equipment@${key}`], personal: {} };
              break;
            case 'minutes':
              inp = {
                ...inp,
                days: days(['m-a', 'm-b'], (i) => (i === day ? { [meal]: { minutes: 10 } } : {})),
              };
              expected = { shared: [`tooLong@${key}`], personal: {} };
              break;
            case 'ruleMax':
              at(lunch, { recipeId: 'r-pasta-l' });
              at(dinner, { recipeId: 'r-pasta-d' });
              expected = { shared: [], personal: { 'm-a': [`ruleMax@${dinner}`] } };
              break;
            case 'leftover': {
              // A leftover of the first dinner, more than 2 fridge days later (or exactly 2: valid).
              const src = '2027-01-04:dinner:shared:all';
              const target = `${date}:dinner:shared:all`;
              if (day === 0) {
                at(target, { leftoverOf: src });
                expected = { shared: [`badLeftover@${target}`], personal: {} };
              } else {
                at(target, { leftoverOf: src });
                expected =
                  day > 2
                    ? { shared: [`badLeftover@${target}`], personal: {} }
                    : { shared: [], personal: {} };
              }
              break;
            }
          }
          expect(validatePlannerInput(inp).errors).toEqual([]);
          const r = checkWeek({ meals: week }, inp);
          expect({
            shared: r.shared.map((v) => `${v.code}@${v.key}`),
            personal: Object.fromEntries(
              Object.entries(r.personal).map(([m, vs]) => [m, vs.map((v) => `${v.code}@${v.key}`)]),
            ),
          }).toEqual(expected);
        },
      ),
      { seed: 37, numRuns: 200 },
    );
  }, 60_000);

  /** A week over the input's cells with random picks, eater edits and leftovers. */
  const caseArb = plannerInputArb.chain((inp) => {
    const cells = mealCells(inp.days);
    const ids = [...inp.recipes.map((r) => r.id), 'r-404'];
    return fc
      .tuple(
        ...cells.map(() =>
          fc.record({
            pick: fc.option(fc.constantFrom(...ids), { nil: null }),
            leftover: fc.option(fc.nat({ max: Math.max(0, cells.length - 1) }), {
              freq: 5,
              nil: null,
            }),
            wrong: fc.integer({ min: 0, max: 19 }),
          }),
        ),
      )
      .map((picks) => {
        const week: CheckedMeal[] = weekOf(inp, null).map((m, i) => {
          const p = picks[i];
          const src = p?.leftover == null ? null : (cells[p.leftover]?.key ?? null);
          return {
            ...m,
            recipeId: p?.pick ?? null,
            leftoverOf: src,
            eaters: p?.wrong === 0 ? [...m.eaters, 'm-a'] : m.eaters,
          };
        });
        return { inp, week };
      });
  });

  it('P1: shared violations never name a member or a sensitivity; private data stays personal', () => {
    fc.assert(
      fc.property(caseArb, ({ inp, week }) => {
        const marked: PlannerInput = {
          ...inp,
          eaters: inp.eaters.map((e) => ({
            ...e,
            rules: e.rules && markStrings(e.rules, '§', false),
          })),
        };
        const r = checkWeek({ meals: week }, marked);
        const keys = new Set([...mealCells(inp.days).map((c) => c.key), ...week.map((m) => m.key)]);
        for (const v of r.shared) {
          expect(SHARED_VIOLATION_CODES).toContain(v.code);
          expect(keys.has(v.key)).toBe(true);
          expect(Object.keys(v).sort()).toEqual(['code', 'key']);
          for (const s of [...SENSITIVITIES, 'm-a', 'm-b']) expect(v.code).not.toContain(s);
        }
        expect(JSON.stringify(r)).not.toContain('§');

        // m-b's sensitivities and blocks only surface as `notForEveryone` and in personal['m-b'].
        const clean: PlannerInput = {
          ...marked,
          eaters: marked.eaters.map((e) =>
            e.memberId === 'm-b' ? { ...e, sensitivities: [], blocked: [] } : e,
          ),
        };
        const c = checkWeek({ meals: week }, clean);
        const strip = (vs: readonly { code: string }[]) =>
          vs.filter((v) => v.code !== 'notForEveryone');
        expect(strip(r.shared)).toEqual(strip(c.shared));
        expect(r.personal['m-a']).toEqual(c.personal['m-a']);
        const bOnly = (vs: readonly { code: string }[] = []) =>
          vs.filter((v) => v.code !== 'sensitivity' && v.code !== 'blocked');
        expect(bOnly(r.personal['m-b'])).toEqual(bOnly(c.personal['m-b']));
      }),
      { seed: 38, numRuns: 200 },
    );
  }, 60_000);

  it('D1: frozen inputs, repeat runs and shuffled recipes give deep-equal results', () => {
    fc.assert(
      fc.property(
        caseArb.chain((x) =>
          fc
            .shuffledSubarray([...x.inp.recipes], { minLength: x.inp.recipes.length })
            .map((s) => ({ ...x, s })),
        ),
        ({ inp, week, s }) => {
          const a = checkWeek({ meals: week }, inp);
          const frozen = deepFreeze(
            JSON.parse(JSON.stringify({ inp, week })) as { inp: PlannerInput; week: CheckedMeal[] },
          );
          const b = checkWeek({ meals: frozen.week }, frozen.inp);
          const c = checkWeek({ meals: week }, { ...inp, recipes: s });
          expect(b).toEqual(a);
          expect(c).toEqual(a);
        },
      ),
      { seed: 39, numRuns: 200 },
    );
  }, 60_000);
});

function pick(inp: PlannerInput, id: string) {
  const r = inp.recipes.find((x) => x.id === id);
  if (!r) throw new Error(`missing ${id}`);
  return r;
}
