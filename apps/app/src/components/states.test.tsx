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
import { EmptyState, ErrorState, LoadingState } from './states';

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

  it('pending loader past 1000ms shows LoadingState', async () => {
    vi.useFakeTimers();
    const router = mini(() => new Promise<void>(() => undefined));
    render(<RouterProvider router={router} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent(t('states.loading'));
  });
});
