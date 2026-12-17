import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import type { ProductsApi } from '@/shopping/api';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';

vi.setConfig({ testTimeout: 30_000 });

const loads = vi.hoisted(() => ({ count: 0 }));
// The lazy product-index chunk fails to load (offline or flaky first visit).
vi.mock('@/shopping/product-index', () => {
  loads.count += 1;
  throw new Error('chunk failed');
});

afterEach(cleanup);

describe('Recorrentes with a failed product-index chunk (041e)', () => {
  it('shows the load error with a retry that tries the chunk again, not a endless skeleton', async () => {
    const user = userEvent.setup();
    const products: ProductsApi = {
      list: vi.fn(() => Promise.resolve([])),
      create: vi.fn(),
      setRecurring: vi.fn(),
    };
    const queryClient = createQueryClient();
    queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
    const router = createAppRouter({
      history: createMemoryHistory({ initialEntries: ['/compras/recorrentes'] }),
      queryClient,
      auth: fakeAuth(FAKE_ME),
      products,
    });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const message = t('screens.shopping.recurring.loadFailed');
    expect(await screen.findByText(message, {}, { timeout: 15_000 })).toBeInTheDocument();
    const before = loads.count;
    await user.click(screen.getByRole('button', { name: t('states.error.retry') }));
    await waitFor(() => {
      expect(loads.count).toBeGreaterThan(before);
    });
    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});
