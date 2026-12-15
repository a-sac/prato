import { vi } from 'vitest';
import type { Estimate, EstimateApi } from '@/shopping/estimate-api';

const m = (low: number, high = low) => ({ low, mid: Math.round((low + high) / 2), high });

/** A synthetic 064b body: two eligible stores, one cheaper, one missing item, a budget. */
export function estimateBody(patch: Partial<Estimate> = {}): Estimate {
  return {
    start: '2025-12-08',
    lines: 4,
    settings: { budgetCents: null, mainStoreId: null },
    stores: [
      {
        id: 's1',
        name: 'Loja Um',
        ...m(1800, 2200),
        coverage: 0.75,
        eligible: true,
        confidence: 'medium',
        priced: 3,
        missing: 1,
        assumed: 0,
        promoLines: 0,
      },
      {
        id: 's2',
        name: 'Loja Dois',
        ...m(1500, 1900),
        coverage: 0.75,
        eligible: true,
        confidence: 'high',
        priced: 3,
        missing: 1,
        assumed: 0,
        promoLines: 0,
      },
    ],
    verdict: { kind: 'cheapest', storeId: 's2', saving: m(300, 400) },
    split: null,
    reference: { storeId: 's2', ...m(1500, 1900), missing: 1 },
    missing: ['i4'],
    budget: null,
    names: { i4: 'Sal' },
    ...patch,
  };
}

export function fakeEstimate(body: Estimate | (() => Promise<Estimate>) = estimateBody()) {
  const get = vi.fn<EstimateApi['get']>(() =>
    typeof body === 'function' ? body() : Promise.resolve(body),
  );
  return { api: { get } satisfies EstimateApi, get };
}
