import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ProductsApi } from './api';
import { productsKey } from './query';
import { canStep, useSetRecurring } from './recurring';

describe('canStep', () => {
  it('is false at the bounds and true inside them', () => {
    expect(canStep(1, 'unit', -1)).toBe(false);
    expect(canStep(50, 'unit', 1)).toBe(false);
    expect(canStep(3, 'unit', 1)).toBe(true);
    expect(canStep(25_000, 'g', 1)).toBe(false);
  });
});

describe('useSetRecurring refetch gate', () => {
  it('refetches after the last own save even while an unrelated mutation is pending', async () => {
    const client = new QueryClient();
    const api = { setRecurring: () => Promise.resolve({ ok: true }) } as unknown as ProductsApi;
    const spy = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(
      () => ({
        recurring: useSetRecurring(api, '2026-12-10'),
        other: useMutation({
          mutationKey: ['unrelated'],
          mutationFn: () => new Promise<void>(() => undefined),
        }),
      }),
      { wrapper },
    );
    act(() => {
      result.current.other.mutate();
    });
    await waitFor(() => {
      expect(client.isMutating({ mutationKey: ['unrelated'] })).toBe(1);
    });
    await act(async () => {
      await result.current.recurring.mutateAsync({
        key: 'a',
        next: { everyWeeks: 1, qty: 1 } as never,
        prev: undefined,
      });
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: productsKey });
  });
});
