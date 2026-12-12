import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { routerDefaults } from '@/router';
import { DelayedLoadingState, EmptyState, ErrorState, LoadingState } from './states';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

function mini(loader: () => Promise<void>) {
  const root = createRootRoute({ component: Outlet });
  const route = createRoute({
    getParentRoute: () => root,
    path: '/',
    loader,
    component: () => <p>conteudo-ok</p>,
  });
  return createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    ...routerDefaults,
  });
}

describe('states', () => {
  it('EmptyState renders title, body, action; axe clean', async () => {
    const { container } = render(
      <EmptyState title="T" body="B" action={<button type="button">act</button>} />,
    );
    expect(screen.getByText('T')).toBeInTheDocument();
    expect(screen.getByText('B')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'act' })).toBeInTheDocument();
    expect((await axe.run(container, axeOpts)).violations).toEqual([]);
  });

  it('ErrorState and LoadingState are axe clean', async () => {
    const { container } = render(
      <>
        <ErrorState onRetry={() => undefined} />
        <LoadingState />
      </>,
    );
    expect((await axe.run(container, axeOpts)).violations).toEqual([]);
  });

  it('loader error shows ErrorState without leaking message; retry recovers', async () => {
    let calls = 0;
    const router = mini(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error('secret-detail-123'));
      return Promise.resolve();
    });
    render(<RouterProvider router={router} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(t('states.error.title'));
    expect(alert).toHaveTextContent(t('states.error.body'));
    expect(document.body.textContent).not.toContain('secret-detail-123');
    await userEvent.click(screen.getByRole('button', { name: t('states.error.retry') }));
    expect(await screen.findByText('conteudo-ok')).toBeInTheDocument();
  });

  it('a route loader resolving at 250ms never shows LoadingState', async () => {
    vi.useFakeTimers();
    const router = mini(() => new Promise<void>((r) => setTimeout(r, 250)));
    render(<RouterProvider router={router} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    expect(screen.getByText('conteudo-ok')).toBeInTheDocument();
  });

  it('a route loader taking 2000ms shows LoadingState from 300ms (AC8)', async () => {
    vi.useFakeTimers();
    const router = mini(() => new Promise<void>((r) => setTimeout(r, 2000)));
    render(<RouterProvider router={router} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent(t('states.loading'));
  });

  it('routerDefaults delays the skeleton by 300ms', () => {
    expect(routerDefaults.defaultPendingMs).toBe(300);
    expect(routerDefaults.defaultPendingMinMs).toBe(300);
  });
});

describe('DelayedLoadingState (AC9)', () => {
  it('has an empty polite region at once and the skeleton after 300ms', async () => {
    const { container } = render(<DelayedLoadingState delayMs={50} />);
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();
    expect((await axe.run(container, axeOpts)).violations).toEqual([]);
    expect(await screen.findByText(t('states.loading'))).toBeInTheDocument();
    expect(screen.getByRole('status')).toBe(region);
    expect(region.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect((await axe.run(container, axeOpts)).violations).toEqual([]);
  });

  it('shows the skeleton at 300ms by default', () => {
    vi.useFakeTimers();
    render(<DelayedLoadingState />);
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(region).toHaveTextContent(t('states.loading'));
  });

  it('never renders the skeleton when unmounted before 300ms', () => {
    vi.useFakeTimers();
    const { unmount } = render(<DelayedLoadingState />);
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    unmount();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByText(t('states.loading'))).toBeNull();
  });
});
