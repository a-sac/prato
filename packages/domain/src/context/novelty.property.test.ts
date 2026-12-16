// 028d (spec 028 AC11, test plan P7): the household novelty level and `maxNewOf`.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validHouseholdArb } from '../../test/arbitraries/context';
import { plannerInputArb } from '../../test/arbitraries/planner';
import { generateWeek } from '../planner/generate';
import { defaultHouseholdContext } from './defaults';
import { loadHouseholdContext } from './maintain';
import { maxNewOf } from './novelty';
import { applyHouseholdOps, type HouseholdOp } from './ops';
import { NOVELTY_LEVELS, type NoveltyLevel } from './types';
import { validateHouseholdContext } from './validate';

const IDS = ['m-a', 'm-b'];
const runs = { numRuns: 200, seed: 2804 };
const ctx = { memberIds: IDS, newId: () => 'new-1' };
const hArb = validHouseholdArb(IDS);
const TODAY = '2027-01-04';
const levelArb = fc.constantFrom(...NOVELTY_LEVELS);
const noveltyOp = (level: NoveltyLevel): HouseholdOp => ({ op: 'setNovelty', level });
const val = (r: ReturnType<typeof applyHouseholdOps>) => (r.ok ? r.value : null);

describe('maxNewOf', () => {
  it('maps every level, and absence means balanced', () => {
    expect(NOVELTY_LEVELS.map((l) => maxNewOf(l))).toEqual([0, 1, 2, 3]);
    expect(maxNewOf(undefined)).toBe(maxNewOf('balanced'));
    expect(maxNewOf(undefined)).toBe(2);
  });
});

describe('household context novelty key', () => {
  it('leaves the default and existing documents without a novelty key', () => {
    expect(defaultHouseholdContext(IDS)).not.toHaveProperty('novelty');
    fc.assert(
      fc.property(hArb, (h) => {
        const r = loadHouseholdContext(h, IDS, TODAY);
        expect(r.ok).toBe(true);
        if (r.ok) {
          expect(r.value).not.toHaveProperty('novelty');
          expect(r.value.v).toBe(1);
        }
      }),
      runs,
    );
  });

  it('setNovelty is an idempotent set that commutes with other keys and keeps the doc valid', () => {
    fc.assert(
      fc.property(
        hArb,
        levelArb,
        levelArb,
        fc.constantFrom<HouseholdOp>(
          { op: 'setEquipment', item: 'oven', enabled: true },
          { op: 'setBudget', cents: 5000 },
        ),
        (h, a, b, other) => {
          const once = val(applyHouseholdOps(h, [noveltyOp(a)], ctx));
          expect(once?.novelty).toBe(a);
          expect(val(applyHouseholdOps(h, [noveltyOp(a), noveltyOp(a)], ctx))).toEqual(once);
          expect(val(applyHouseholdOps(h, [noveltyOp(b), noveltyOp(a)], ctx))).toEqual(once);
          expect(val(applyHouseholdOps(h, [noveltyOp(a), other], ctx))).toEqual(
            val(applyHouseholdOps(h, [other, noveltyOp(a)], ctx)),
          );
          expect(validateHouseholdContext(once, IDS).ok).toBe(true);
          const loaded = loadHouseholdContext(once, IDS, TODAY);
          expect(loaded.ok && loaded.value.novelty).toBe(a);
          // Other ops keep the stored level.
          expect(val(applyHouseholdOps(once, [other], ctx))?.novelty).toBe(a);
        },
      ),
      runs,
    );
  });

  it('rejects unknown levels in ops and stored docs', () => {
    const h = defaultHouseholdContext(IDS);
    for (const level of ['wild', '', 2, null]) {
      const r = applyHouseholdOps(h, [{ op: 'setNovelty', level } as unknown as HouseholdOp], ctx);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.issues).toEqual([{ code: 'badShape', path: 'ops[0].level' }]);
      const v = validateHouseholdContext({ ...h, novelty: level }, IDS);
      expect(v.errors).toEqual([{ code: 'badShape', path: 'novelty' }]);
    }
    const extra = applyHouseholdOps(
      h,
      [{ op: 'setNovelty', level: 'none', x: 1 } as unknown as HouseholdOp],
      ctx,
    );
    expect(extra.ok).toBe(false);
  });
});

describe('P7 novelty in the planner', () => {
  it('an absent level gives byte-identical output to the old fixed maxNew 2', () => {
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const before = generateWeek({ ...inp, novelty: { maxNew: 2, strict: true } });
        const after = generateWeek({
          ...inp,
          novelty: { maxNew: maxNewOf(undefined), strict: true },
        });
        expect(JSON.stringify(after)).toBe(JSON.stringify(before));
      }),
      runs,
    );
  });

  it('`none` places no new dish; every level stays within its cap', () => {
    fc.assert(
      fc.property(plannerInputArb, levelArb, (inp, level) => {
        const r = generateWeek({ ...inp, novelty: { maxNew: maxNewOf(level), strict: true } });
        if (!r.ok) return;
        expect(r.value.stats.newDistinct).toBeLessThanOrEqual(maxNewOf(level));
        if (level === 'none') expect(r.value.stats.newDistinct).toBe(0);
      }),
      runs,
    );
  });
});
