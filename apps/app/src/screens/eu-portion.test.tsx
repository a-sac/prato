import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import type { PortionApi, PortionResult } from '@/me/portion';
import { createAppRouter } from '@/router';
import { fakeAuth } from '@/test/fake-auth';
import { fakeLeftovers } from '@/test/fake-leftovers';
import { fakePortion } from '@/test/fake-portion';

// Spec 031b: Eu → "Porção habitual" (AC5–AC7).

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

async function setup(portion: PortionApi = fakePortion(), queryClient = createQueryClient()) {
  const history = createMemoryHistory({ initialEntries: ['/hoje', '/eu'] });
  const router = createAppRouter({
    history,
    queryClient,
    auth: fakeAuth(),
    portion,
    leftovers: fakeLeftovers(),
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: t('nav.me') });
  return { queryClient };
}

const section = () => screen.getByRole('region', { name: t('screens.me.portion.title') });
const select = async () =>
  within(section()).findByRole('combobox', { name: t('screens.me.portion.label') });
const optLabel = (k: Parameters<typeof t>[0]) => t(k);

describe('AC5 render', () => {
  it('sits between the links and Conta, shows the server value and seven options in order', async () => {
    await setup(fakePortion(1.5));
    const sel = await select();
    expect(sel).toHaveValue('1.5');
    expect(
      within(sel)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      t('screens.me.portion.options.half'),
      t('screens.me.portion.options.threeQuarters'),
      t('screens.me.portion.options.one'),
      t('screens.me.portion.options.oneQuarter'),
      t('screens.me.portion.options.oneHalf'),
      t('screens.me.portion.options.oneThreeQuarters'),
      t('screens.me.portion.options.two'),
    ]);
    expect(sel).toHaveAccessibleDescription(t('screens.me.portion.hint'));
    expect(section()).toHaveTextContent(t('screens.me.portion.sharedNote'));
    const conta = screen.getByRole('region', { name: t('screens.me.account.title') });
    expect(
      section().compareDocumentPosition(conta) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(sel.className).toMatch(/min-h-11/);
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });
});

describe('AC6 save on change', () => {
  it('sends { scale } only, shows the status, and is keyboard operable', async () => {
    const api = fakePortion();
    await setup(api);
    const user = userEvent.setup();
    const sel = await select();
    await user.selectOptions(sel, optLabel('screens.me.portion.options.oneHalf'));
    await waitFor(() => {
      expect(within(section()).getByRole('status')).toHaveTextContent(
        t('screens.me.portion.saved'),
      );
    });
    expect(api.set).toHaveBeenCalledExactlyOnceWith(1.5);
    expect(sel).toHaveValue('1.5');
    expect(sel).not.toHaveAttribute('aria-disabled');
  });

  it('a successful save followed by a failing GET shows no unconfirmed alert', async () => {
    const api = fakePortion();
    await setup(api);
    const user = userEvent.setup();
    const sel = await select();
    api.get.mockImplementation(() => Promise.reject(new Error('net')));
    await user.selectOptions(sel, optLabel('screens.me.portion.options.two'));
    await waitFor(() => {
      expect(within(section()).getByRole('status')).toHaveTextContent(
        t('screens.me.portion.saved'),
      );
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(within(section()).getByRole('alert')).toBeEmptyDOMElement();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(sel).toHaveValue('2');
    expect(sel).not.toHaveAttribute('aria-disabled');
  });

  it('ignores a change while one is in flight', async () => {
    const api = fakePortion();
    let release: (r: PortionResult) => void = () => undefined;
    api.set.mockImplementationOnce(
      () =>
        new Promise<PortionResult>((r) => {
          release = r;
        }),
    );
    await setup(api);
    const user = userEvent.setup();
    const sel = await select();
    await user.selectOptions(sel, optLabel('screens.me.portion.options.two'));
    expect(sel).toHaveValue('2');
    expect(sel).toHaveAttribute('aria-disabled', 'true');
    await user.selectOptions(sel, optLabel('screens.me.portion.options.half'));
    expect(api.set).toHaveBeenCalledTimes(1);
    expect(sel).toHaveValue('2');
    await act(async () => {
      release({ ok: true, portion: { scale: 2 } });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(sel).not.toHaveAttribute('aria-disabled');
    });
  });

  it('a failure shows the danger notice, holds until the re-read, then shows the server value', async () => {
    const api = fakePortion();
    api.set.mockImplementationOnce(() => Promise.resolve({ ok: false, error: { status: 500 } }));
    await setup(api);
    const user = userEvent.setup();
    const sel = await select();
    await user.selectOptions(sel, optLabel('screens.me.portion.options.two'));
    await waitFor(() => {
      expect(within(section()).getByRole('alert')).toHaveTextContent(
        t('screens.me.portion.failed'),
      );
    });
    await waitFor(() => {
      expect(sel).not.toHaveAttribute('aria-disabled');
    });
    expect(sel).toHaveValue('1');
    expect(api.get.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('a failed re-read keeps the select held with the unconfirmed notice', async () => {
    const api = fakePortion();
    api.set.mockImplementationOnce(() => Promise.reject(new Error('net')));
    await setup(api);
    const user = userEvent.setup();
    const sel = await select();
    api.get.mockImplementation(() => Promise.reject(new Error('net')));
    await user.selectOptions(sel, optLabel('screens.me.portion.options.two'));
    // The re-read retries once (~1s backoff) before failing.
    await waitFor(
      () => {
        expect(within(section()).getByRole('alert')).toHaveTextContent(
          t('screens.me.portion.unconfirmed'),
        );
      },
      { timeout: 4000 },
    );
    expect(sel).toHaveAttribute('aria-disabled', 'true');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('offline shows the warning, sends nothing and keeps the server value', async () => {
    const api = fakePortion(0.75);
    await setup(api);
    const sel = await select();
    onlineManager.setOnline(false);
    await userEvent.setup().selectOptions(sel, optLabel('screens.me.portion.options.two'));
    expect(within(section()).getByRole('status')).toHaveTextContent(
      t('screens.me.portion.offline'),
    );
    expect(api.set).not.toHaveBeenCalled();
    expect(sel).toHaveValue('0.75');
  });
});

describe('AC7 states', () => {
  it('a load error shows the message with a retry that reloads', async () => {
    const api = fakePortion(1.25);
    api.get.mockImplementation(() => Promise.reject(new Error('x')));
    await setup(api);
    // The query client retries once (~1s backoff) before surfacing the error.
    await within(section()).findByText(t('screens.me.portion.loadFailed'), {}, { timeout: 4000 });
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    api.get.mockImplementation(() => Promise.resolve({ scale: 1.25 }));
    await userEvent
      .setup()
      .click(within(section()).getByRole('button', { name: t('states.error.retry') }));
    expect(await select()).toHaveValue('1.25');
  });

  it('shows the loading status and the heading while the first GET is pending', async () => {
    const api = fakePortion();
    api.get.mockImplementation(() => new Promise(() => undefined));
    await setup(api);
    expect(within(section()).getByRole('heading', { name: t('screens.me.portion.title') }));
    await waitFor(() => {
      expect(within(section()).getByRole('status')).toHaveTextContent(t('states.loading'));
    });
    expect(within(section()).queryByRole('combobox')).toBeNull();
  });

  it('offline with a cached value still shows it', async () => {
    const api = fakePortion(1.75);
    const queryClient = createQueryClient();
    await setup(api, queryClient);
    expect(await select()).toHaveValue('1.75');
    cleanup();
    onlineManager.setOnline(false);
    api.get.mockImplementation(() => Promise.reject(new Error('offline')));
    await setup(api, queryClient);
    expect(await select()).toHaveValue('1.75');
    expect(within(section()).queryByText(t('screens.me.portion.loadFailed'))).toBeNull();
  });
});
