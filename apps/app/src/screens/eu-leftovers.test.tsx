import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import type { LeftoversApi, LeftoversResult } from '@/me/leftovers';
import { createAppRouter } from '@/router';
import { fakeAuth } from '@/test/fake-auth';
import { fakeLeftovers } from '@/test/fake-leftovers';

// Spec 032b: Eu → "Sobras" (AC7).

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

async function setup(leftovers: LeftoversApi = fakeLeftovers(), queryClient = createQueryClient()) {
  const history = createMemoryHistory({ initialEntries: ['/hoje', '/eu'] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(), leftovers });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: t('nav.me') });
  return { queryClient };
}

const section = () => screen.getByRole('region', { name: t('screens.me.leftovers.title') });
const toggle = async () =>
  within(section()).findByRole('switch', { name: t('screens.me.leftovers.label') });

describe('AC7 render', () => {
  it('sits after Porção habitual, shows the server value, hint and note', async () => {
    await setup(fakeLeftovers(false));
    const sw = await toggle();
    expect(sw).not.toBeChecked();
    expect(sw).toHaveAccessibleDescription(t('screens.me.leftovers.hint'));
    expect(section()).toHaveTextContent(t('screens.me.leftovers.note'));
    const portion = screen.getByRole('region', { name: t('screens.me.portion.title') });
    expect(
      portion.compareDocumentPosition(section()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(sw.closest('label')?.className).toMatch(/min-h-11/);
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('defaults to on', async () => {
    await setup();
    expect(await toggle()).toBeChecked();
  });
});

describe('AC7 save on change', () => {
  it('sends { eatsLeftovers } only, shows the status, and is keyboard operable', async () => {
    const api = fakeLeftovers();
    await setup(api);
    const user = userEvent.setup();
    const sw = await toggle();
    sw.focus();
    await user.keyboard(' ');
    await waitFor(() => {
      expect(within(section()).getByRole('status')).toHaveTextContent(
        t('screens.me.leftovers.saved'),
      );
    });
    expect(api.set).toHaveBeenCalledExactlyOnceWith(false);
    expect(sw).not.toBeChecked();
    expect(sw).not.toHaveAttribute('aria-disabled');
  });

  it('ignores a change while one is in flight', async () => {
    const api = fakeLeftovers();
    let release: (r: LeftoversResult) => void = () => undefined;
    api.set.mockImplementationOnce(
      () =>
        new Promise<LeftoversResult>((r) => {
          release = r;
        }),
    );
    await setup(api);
    const user = userEvent.setup();
    const sw = await toggle();
    await user.click(sw);
    expect(sw).toHaveAttribute('aria-disabled', 'true');
    await user.click(sw);
    expect(api.set).toHaveBeenCalledTimes(1);
    await act(async () => {
      release({ ok: true, leftovers: { eatsLeftovers: false } });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(sw).not.toHaveAttribute('aria-disabled');
    });
  });

  it('a failure shows the danger notice, holds until the re-read, then shows the server value', async () => {
    const api = fakeLeftovers();
    api.set.mockImplementationOnce(() => Promise.resolve({ ok: false, error: { status: 500 } }));
    await setup(api);
    const sw = await toggle();
    await userEvent.setup().click(sw);
    await waitFor(() => {
      expect(within(section()).getByRole('alert')).toHaveTextContent(
        t('screens.me.leftovers.failed'),
      );
    });
    await waitFor(() => {
      expect(sw).not.toHaveAttribute('aria-disabled');
    });
    expect(sw).toBeChecked();
    expect(api.get.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('a failed re-read keeps the switch held with the unconfirmed notice', async () => {
    const api = fakeLeftovers();
    api.set.mockImplementationOnce(() => Promise.reject(new Error('net')));
    await setup(api);
    const sw = await toggle();
    api.get.mockImplementation(() => Promise.reject(new Error('net')));
    await userEvent.setup().click(sw);
    await waitFor(
      () => {
        expect(within(section()).getByRole('alert')).toHaveTextContent(
          t('screens.me.leftovers.unconfirmed'),
        );
      },
      { timeout: 4000 },
    );
    expect(sw).toHaveAttribute('aria-disabled', 'true');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('offline shows the warning, sends nothing and keeps the server value', async () => {
    const api = fakeLeftovers(true);
    await setup(api);
    const sw = await toggle();
    onlineManager.setOnline(false);
    await userEvent.setup().click(sw);
    expect(within(section()).getByRole('status')).toHaveTextContent(
      t('screens.me.leftovers.offline'),
    );
    expect(api.set).not.toHaveBeenCalled();
    expect(sw).toBeChecked();
  });
});

describe('AC7 states', () => {
  it('a load error shows the message with a retry that reloads', async () => {
    const api = fakeLeftovers(false);
    api.get.mockImplementation(() => Promise.reject(new Error('x')));
    await setup(api);
    await within(section()).findByText(t('screens.me.leftovers.loadFailed'), {}, { timeout: 4000 });
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    api.get.mockImplementation(() => Promise.resolve({ eatsLeftovers: false }));
    await userEvent
      .setup()
      .click(within(section()).getByRole('button', { name: t('states.error.retry') }));
    expect(await toggle()).not.toBeChecked();
  });

  it('shows the loading status and the heading while the first GET is pending', async () => {
    const api = fakeLeftovers();
    api.get.mockImplementation(() => new Promise(() => undefined));
    await setup(api);
    expect(within(section()).getByRole('heading', { name: t('screens.me.leftovers.title') }));
    await waitFor(() => {
      expect(within(section()).getByRole('status')).toHaveTextContent(t('states.loading'));
    });
    expect(within(section()).queryByRole('switch')).toBeNull();
  });

  it('offline with a cached value still shows it', async () => {
    const api = fakeLeftovers(false);
    const queryClient = createQueryClient();
    await setup(api, queryClient);
    expect(await toggle()).not.toBeChecked();
    cleanup();
    onlineManager.setOnline(false);
    api.get.mockImplementation(() => Promise.reject(new Error('offline')));
    await setup(api, queryClient);
    expect(await toggle()).not.toBeChecked();
    expect(within(section()).queryByText(t('screens.me.leftovers.loadFailed'))).toBeNull();
  });
});
