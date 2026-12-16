import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validHouseholdArb } from '../../test/arbitraries/context';
import { PRICE_BOUNDS } from '../prices/bounds';
import { parseEuroCents } from '../prices/display';
import { CONTEXT_BOUNDS } from './bounds';
import { defaultHouseholdContext } from './defaults';
import { loadHouseholdContext } from './maintain';
import { applyHouseholdOps, type HouseholdOp } from './ops';
import { validateHouseholdContext } from './validate';

const IDS = ['m-a', 'm-b'];
const runs = { numRuns: 200, seed: 6401 };
const ctx = { memberIds: IDS, newId: () => 'new-1' };
const hArb = validHouseholdArb(IDS);
const TODAY = '2027-01-04';
const budgetOp = fc.record({
  op: fc.constant<'setBudget'>('setBudget'),
  cents: fc.option(fc.integer({ min: 1000, max: 100_000 }), { nil: null }),
});
const mainOp = fc.record({
  op: fc.constant<'setMainStore'>('setMainStore'),
  storeId: fc.option(fc.constantFrom('s1', 's2', 's3'), { nil: null }),
});
const shopOp: fc.Arbitrary<HouseholdOp> = fc.oneof(budgetOp, mainOp);
const val = (r: ReturnType<typeof applyHouseholdOps>) => (r.ok ? r.value : null);

describe('household context shopping key', () => {
  it('leaves the default and existing documents without a shopping key', () => {
    expect(defaultHouseholdContext(IDS)).not.toHaveProperty('shopping');
    fc.assert(
      fc.property(hArb, (h) => {
        const r = loadHouseholdContext(h, IDS, TODAY);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value).not.toHaveProperty('shopping');
      }),
      runs,
    );
  });

  it('applies idempotent, commuting shopping ops, other ops included', () => {
    fc.assert(
      fc.property(
        hArb,
        shopOp,
        fc.oneof(
          shopOp,
          fc.constant<HouseholdOp>({ op: 'setEquipment', item: 'oven', enabled: true }),
        ),
        (h, a, b) => {
          const once = val(applyHouseholdOps(h, [a], ctx));
          expect(once).not.toBeNull();
          expect(val(applyHouseholdOps(h, [a, a], ctx))).toEqual(once);
          if (a.op !== b.op) {
            expect(val(applyHouseholdOps(h, [a, b], ctx))).toEqual(
              val(applyHouseholdOps(h, [b, a], ctx)),
            );
          }
          expect(validateHouseholdContext(once, IDS).ok).toBe(true);
        },
      ),
      runs,
    );
  });

  it('sets, keeps and clears the settings', () => {
    const h = defaultHouseholdContext(IDS);
    const a = val(applyHouseholdOps(h, [{ op: 'setBudget', cents: 5000 }], ctx));
    expect(a?.shopping).toEqual({ budgetCents: 5000, mainStoreId: null });
    const b = val(applyHouseholdOps(a, [{ op: 'setMainStore', storeId: 's1' }], ctx));
    expect(b?.shopping).toEqual({ budgetCents: 5000, mainStoreId: 's1' });
    const c = val(
      applyHouseholdOps(
        b,
        [
          { op: 'setBudget', cents: null },
          { op: 'setMainStore', storeId: null },
        ],
        ctx,
      ),
    );
    expect(c).not.toHaveProperty('shopping');
    const d = val(applyHouseholdOps(b, [{ op: 'setEquipment', item: 'oven', enabled: true }], ctx));
    expect(d?.shopping).toEqual(b?.shopping);
  });

  it('enforces the budget bounds', () => {
    const h = defaultHouseholdContext(IDS);
    const { min, max } = CONTEXT_BOUNDS.budgetCents;
    for (const cents of [min - 1, max + 1, 12.5, Number.NaN]) {
      const r = applyHouseholdOps(h, [{ op: 'setBudget', cents }], ctx);
      expect(r.ok).toBe(false);
      if (!r.ok)
        expect(r.issues?.some((i) => i.code === 'badBudget' || i.code === 'notFinite')).toBe(true);
    }
    expect(applyHouseholdOps(h, [{ op: 'setBudget', cents: min }], ctx).ok).toBe(true);
    expect(applyHouseholdOps(h, [{ op: 'setBudget', cents: max }], ctx).ok).toBe(true);
    const bad = { ...h, shopping: { budgetCents: 5, mainStoreId: null } };
    const v = validateHouseholdContext(bad, IDS);
    expect(v.errors.map((e) => e.code)).toContain('badBudget');
  });

  it('reports unknownStore iff storeIds is given and the id is absent', () => {
    const h = defaultHouseholdContext(IDS);
    fc.assert(
      fc.property(
        fc.constantFrom('s1', 's2', 's3'),
        fc.option(fc.subarray(['s1', 's2']), { nil: undefined }),
        (id, storeIds) => {
          const r = applyHouseholdOps(h, [{ op: 'setMainStore', storeId: id }], {
            ...ctx,
            ...(storeIds ? { storeIds } : {}),
          });
          const unknown = storeIds !== undefined && !storeIds.includes(id);
          expect(r.ok).toBe(!unknown);
          if (!r.ok) expect((r.issues ?? []).map((i) => i.code)).toContain('unknownStore');
        },
      ),
      runs,
    );
    expect(
      applyHouseholdOps(h, [{ op: 'setMainStore', storeId: null }], { ...ctx, storeIds: [] }).ok,
    ).toBe(true);
  });

  it('loads a stored main store without checking stores', () => {
    const h = {
      ...defaultHouseholdContext(IDS),
      shopping: { budgetCents: 2000, mainStoreId: 'gone' },
    };
    const r = loadHouseholdContext(h, IDS, TODAY);
    expect(r.ok && r.value.shopping).toEqual(h.shopping);
  });
});

describe('parseEuroCents bounds', () => {
  it('keeps the default and takes optional bounds', () => {
    expect(parseEuroCents('1,89')).toBe(189);
    expect(parseEuroCents('0,01')).toBe(1);
    expect(parseEuroCents('20', CONTEXT_BOUNDS.budgetCents)).toBe(2000);
    expect(parseEuroCents('5', CONTEXT_BOUNDS.budgetCents)).toBeNull();
    expect(parseEuroCents('1001', CONTEXT_BOUNDS.budgetCents)).toBeNull();
    fc.assert(
      fc.property(fc.string(), (s) => {
        expect(parseEuroCents(s)).toBe(parseEuroCents(s, PRICE_BOUNDS.priceCents));
      }),
      runs,
    );
  });
});
