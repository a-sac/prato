import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useFoodIndex } from './use-food-index.ts';

// 026h: a failed lazy load is retried on the next use instead of being remembered for the session.
const state = vi.hoisted(() => ({ fail: true }));
const lookup = vi.hoisted(() => ({
  suggest: () => [],
  match: () => undefined,
  food: () => undefined,
}));
vi.mock('./food-index', () => ({
  get foodLookup() {
    if (state.fail) throw new Error('chunk failed');
    return lookup;
  },
}));
vi.mock('@/components/food-combobox', () => ({}));

describe('useFoodIndex', () => {
  it('does not memoise a failed load', async () => {
    const first = renderHook(() => useFoodIndex());
    await new Promise((r) => setTimeout(r, 100));
    expect(first.result.current).toBeUndefined();
    first.unmount();
    state.fail = false;
    const again = renderHook(() => useFoodIndex());
    await waitFor(() => {
      expect(again.result.current).toBe(lookup);
    });
  });
});
