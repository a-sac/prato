import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/auth/api';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { ClaudeLoadError } from '@/claude/api';
import type { ClaudeApi } from '@/claude/api';
import { connectionsKey } from '@/claude/query';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { CONN_CLAUDE, CONN_UNVERIFIED, fakeClaude } from '@/test/fake-claude';

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  if (Object.hasOwn(navigator, 'clipboard')) Reflect.deleteProperty(navigator, 'clipboard');
});

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

async function setup({
  claude = fakeClaude(),
  auth = fakeAuth(),
  path = '/eu/claude',
}: { claude?: ClaudeApi; auth?: ReturnType<typeof fakeAuth>; path?: string } = {}) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const router = createAppRouter({ history, queryClient, auth, claude });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return { router, queryClient, auth };
}

const listHeading = () =>
  screen.getByRole('heading', { level: 2, name: t('screens.claude.list.title') });
const disconnectButtons = () => screen.queryAllByRole('button', { name: /^Desligar (?!todos)/ });

function must<T>(v: T | undefined): T {
  if (v === undefined) throw new Error('missing element');
  return v;
}

async function firstDisconnect(): Promise<HTMLElement> {
  const [first] = await screen.findAllByRole('button', { name: /^Desligar (?!todos)/ });
  if (!first) throw new Error('no Desligar button');
  return first;
}

describe('Ligar ao Claude: entry and guide (AC1–AC4, AC9)', () => {
  it('Eu has a row to the screen', async () => {
    await setup({ path: '/eu' });
    const link = screen.getByRole('link', { name: t('screens.claude.row') });
    expect(link).toHaveAttribute('href', '/eu/claude');
  });

  it('shows h1, title, back link, URL, steps and notes without waiting for the list', async () => {
    const claude = fakeClaude();
    claude.list.mockImplementation(() => new Promise(() => undefined));
    await setup({ claude });
    expect(document.title).toBe(t('shell.pageTitle', { page: t('screens.claude.title') }));
    const back = within(document.querySelector('main') ?? document.body).getAllByRole('link', {
      name: 'Eu',
    });
    expect(
      back.some((a) => a.getAttribute('href') === '/eu' && !a.hasAttribute('aria-current')),
    ).toBe(true);
    expect(screen.getByText(`${window.location.origin}/mcp`)).toBeInTheDocument();
    const ol = document.querySelector('ol');
    expect(ol?.querySelectorAll(':scope > li')).toHaveLength(4);
    const a = screen.getByRole('link', { name: t('screens.claude.steps.oneLink') });
    expect(a).toHaveAttribute('href', 'https://claude.ai/customize/connectors');
    expect(a).toHaveAttribute('target', '_blank');
    expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText(t('screens.claude.steps.freePlan'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.claude.privacy'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.claude.intro'))).toBeInTheDocument();
  });

  it('AC9: no skeleton before 300 ms, one after; the guide is there throughout', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 5 });
    try {
      const claude = fakeClaude();
      claude.list.mockImplementation(() => new Promise(() => undefined));
      await setup({ claude });
      const guide = () => {
        expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
        expect(screen.getByText(`${window.location.origin}/mcp`)).toBeInTheDocument();
        expect(document.querySelector('ol')?.querySelectorAll(':scope > li')).toHaveLength(4);
      };
      guide();
      expect(screen.queryByText(t('states.loading'))).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(screen.queryByText(t('states.loading'))).toBeNull();
      guide();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(screen.getByText(t('states.loading')).closest('[role="status"]')).not.toBeNull();
      guide();
    } finally {
      vi.useRealTimers();
    }
  });

  it('copies the URL and announces it', async () => {
    const user = userEvent.setup();
    await setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(screen.getByRole('button', { name: t('screens.claude.url.copy') }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/mcp`);
    expect(await screen.findByText(t('screens.claude.url.copied'))).toBeInTheDocument();
  });

  it('falls back to a warning when the clipboard is missing or rejects', async () => {
    const user = userEvent.setup();
    await setup();
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    await user.click(screen.getByRole('button', { name: t('screens.claude.url.copy') }));
    expect(await screen.findByText(t('screens.claude.url.copyFailed'))).toBeInTheDocument();
    expect(window.getSelection()?.toString()).toBe(`${window.location.origin}/mcp`);
  });

  it('falls back to a warning when writeText rejects', async () => {
    const user = userEvent.setup();
    await setup();
    const writeText = vi.fn(() => Promise.reject(new Error('denied')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(screen.getByRole('button', { name: t('screens.claude.url.copy') }));
    expect(writeText).toHaveBeenCalled();
    expect(await screen.findByText(t('screens.claude.url.copyFailed'))).toBeInTheDocument();
    expect(window.getSelection()?.toString()).toBe(`${window.location.origin}/mcp`);
  });

  it('shows the URL and copy button offline with no request from the guide', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const claude = fakeClaude();
      claude.list.mockImplementation(() => new Promise(() => undefined));
      onlineManager.setOnline(false);
      await setup({ claude });
      expect(screen.getByText(`${window.location.origin}/mcp`)).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: t('screens.claude.url.copy') }),
      ).toBeInTheDocument();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Ligar ao Claude: list (AC5–AC8)', () => {
  it('labels only from client and never renders clientName or clientHost', async () => {
    const claude = fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]);
    const real = claude.list;
    // The parser (not the fake) drops these; the screen never receives them.
    await setup({ claude });
    expect(real).toHaveBeenCalled();
    await screen.findAllByRole('button', { name: /^Desligar (?!todos)/ });
    expect(disconnectButtons()).toHaveLength(2);
    expect(screen.getByText(t('screens.claude.list.claude'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.claude.list.unverified'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.claude.list.unverifiedHint'))).toBeInTheDocument();
    expect(screen.queryByText('claude.ai')).toBeNull();
    expect(screen.getAllByText(/^Ligado em /)).toHaveLength(2);
  });

  it('gives each Desligar a unique accessible name starting with the visible text', async () => {
    await setup({ claude: fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]) });
    await screen.findAllByRole('button', { name: /^Desligar (?!todos)/ });
    const names = disconnectButtons().map((b) => b.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(2);
    expect(names[0]).toMatch(/^Desligar Claude \(claude\.ai\), ligado em 3 de novembro de 2026$/);
  });

  it('omits an unparsable date', async () => {
    await setup({ claude: fakeClaude([{ ...CONN_CLAUDE, since: 'nope' }]) });
    await screen.findByText(t('screens.claude.list.claude'));
    expect(screen.queryByText(/^Ligado em/)).toBeNull();
  });

  it('empty state', async () => {
    await setup();
    expect(await screen.findByText(t('screens.claude.list.emptyTitle'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.claude.list.emptyBody'))).toBeInTheDocument();
  });

  it('Desligar todos only with two or more rows', async () => {
    await setup({ claude: fakeClaude([CONN_CLAUDE]) });
    await screen.findByText(t('screens.claude.list.claude'));
    expect(
      screen.queryByRole('button', { name: t('screens.claude.list.disconnectAll') }),
    ).toBeNull();
    cleanup();
    await setup({ claude: fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]) });
    expect(
      await screen.findByRole('button', { name: t('screens.claude.list.disconnectAll') }),
    ).toBeInTheDocument();
  });
});

describe('Ligar ao Claude: Desligar (AC6, AC7, AC10)', () => {
  it('revokes one with no dialog, refetches, announces and focuses the h2', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]);
    await setup({ claude });
    await screen.findAllByText(/^Ligado em /);
    await user.click(must(disconnectButtons()[0]));
    expect(claude.revoke).toHaveBeenCalledWith('c-1');
    expect(await screen.findByText(t('screens.claude.list.disconnected'))).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText(t('screens.claude.list.claude'))).toBeNull();
    });
    expect(document.activeElement).toBe(listHeading());
  });

  it('allows one request at a time and marks buttons aria-disabled', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]);
    let release: () => void = () => undefined;
    claude.revoke.mockImplementation(
      () =>
        new Promise((res) => {
          release = () => {
            res({ ok: true });
          };
        }),
    );
    await setup({ claude });
    await screen.findAllByText(/^Ligado em /);
    const [first, second] = disconnectButtons();
    await user.click(must(first));
    expect(await screen.findByText(t('screens.claude.list.disconnecting'))).toBeInTheDocument();
    expect(second).toHaveAttribute('aria-disabled', 'true');
    await user.click(must(second));
    expect(claude.revoke).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await Promise.resolve();
    });
  });

  it('treats 404 as gone', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE]);
    claude.revoke.mockResolvedValue({ ok: false, error: { status: 404, code: undefined } });
    await setup({ claude });
    await user.click(await firstDisconnect());
    expect(await screen.findByText(t('screens.claude.list.disconnected'))).toBeInTheDocument();
  });

  it('Desligar todos sends the bulk call and shows the empty state', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]);
    await setup({ claude });
    await user.click(
      await screen.findByRole('button', { name: t('screens.claude.list.disconnectAll') }),
    );
    expect(claude.revoke).toHaveBeenCalledWith(undefined);
    expect(await screen.findByText(t('screens.claude.list.disconnectedAll'))).toBeInTheDocument();
    expect(await screen.findByText(t('screens.claude.list.emptyTitle'))).toBeInTheDocument();
    expect(document.activeElement).toBe(listHeading());
  });

  it('a failed revoke shows danger, keeps the row and re-enables', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE]);
    claude.revoke.mockResolvedValue({ ok: false, error: { status: 500, code: 'X' } });
    await setup({ claude });
    await user.click(await firstDisconnect());
    expect(await screen.findByText(t('screens.claude.list.revokeFailed'))).toBeInTheDocument();
    expect(screen.queryByText('X')).toBeNull();
    await waitFor(() => {
      expect(disconnectButtons()[0]).not.toHaveAttribute('aria-disabled');
    });
  });

  it('a rejected revoke is the generic failure', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE]);
    claude.revoke.mockRejectedValue(new Error('boom'));
    await setup({ claude });
    await user.click(await firstDisconnect());
    expect(await screen.findByText(t('screens.claude.list.revokeFailed'))).toBeInTheDocument();
  });

  it('offline: sends nothing and warns', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE]);
    await setup({ claude });
    const btn = await firstDisconnect();
    act(() => {
      onlineManager.setOnline(false);
    });
    await user.click(btn);
    expect(claude.revoke).not.toHaveBeenCalled();
    expect(await screen.findByText(t('screens.claude.list.offlineRevoke'))).toBeInTheDocument();
  });

  it('a 401 on revoke invalidates me', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE]);
    claude.revoke.mockResolvedValue({ ok: false, error: { status: 401, code: undefined } });
    const { queryClient } = await setup({ claude });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await user.click(await firstDisconnect());
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
    });
  });
});

describe('Ligar ao Claude: revoke drops the row when the refetch fails (014b)', () => {
  function failListAfterLoad(claude: ReturnType<typeof fakeClaude>) {
    const first = claude.list.getMockImplementation();
    claude.list.mockImplementationOnce(first ?? (() => Promise.resolve([])));
    claude.list.mockImplementation(() => Promise.reject(new ClaudeLoadError(500)));
  }

  it('revoke one: row gone, success shown, no load-failed state', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]);
    failListAfterLoad(claude);
    await setup({ claude });
    await screen.findAllByText(/^Ligado em /);
    await user.click(must(disconnectButtons()[0]));
    expect(await screen.findByText(t('screens.claude.list.disconnected'))).toBeInTheDocument();
    await waitFor(
      () => {
        expect(claude.list.mock.calls.length).toBeGreaterThanOrEqual(3); // load, refetch, retry
      },
      { timeout: 4000 },
    );
    expect(screen.queryByText(t('screens.claude.list.claude'))).toBeNull();
    expect(screen.getByText(t('screens.claude.list.unverified'))).toBeInTheDocument();
    expect(screen.queryByText(t('screens.claude.list.loadFailed'))).toBeNull();
    expect(document.activeElement).toBe(listHeading());
  });

  it('revoke all: empty state, success shown, no load-failed state', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]);
    failListAfterLoad(claude);
    await setup({ claude });
    await user.click(
      await screen.findByRole('button', { name: t('screens.claude.list.disconnectAll') }),
    );
    expect(await screen.findByText(t('screens.claude.list.disconnectedAll'))).toBeInTheDocument();
    await waitFor(
      () => {
        expect(claude.list.mock.calls.length).toBeGreaterThanOrEqual(3); // load, refetch, retry
      },
      { timeout: 4000 },
    );
    expect(screen.getByText(t('screens.claude.list.emptyTitle'))).toBeInTheDocument();
    expect(screen.queryByText(t('screens.claude.list.loadFailed'))).toBeNull();
  });

  it('404: row gone even though the refetch fails', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]);
    claude.revoke.mockResolvedValue({ ok: false, error: { status: 404, code: undefined } });
    failListAfterLoad(claude);
    await setup({ claude });
    await screen.findAllByText(/^Ligado em /);
    await user.click(must(disconnectButtons()[0]));
    expect(await screen.findByText(t('screens.claude.list.disconnected'))).toBeInTheDocument();
    await waitFor(
      () => {
        expect(claude.list.mock.calls.length).toBeGreaterThanOrEqual(3); // load, refetch, retry
      },
      { timeout: 4000 },
    );
    expect(screen.queryByText(t('screens.claude.list.claude'))).toBeNull();
    expect(screen.queryByText(t('screens.claude.list.loadFailed'))).toBeNull();
  });
});

describe('Ligar ao Claude: load errors (AC10)', () => {
  it('a failed load shows danger and Tentar outra vez; the guide stays', async () => {
    const user = userEvent.setup();
    const claude = fakeClaude([CONN_CLAUDE]);
    claude.list
      .mockRejectedValueOnce(new ClaudeLoadError(500))
      .mockRejectedValueOnce(new ClaudeLoadError(500));
    await setup({ claude });
    expect(
      await screen.findByText(t('screens.claude.list.loadFailed'), {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.getByText(`${window.location.origin}/mcp`)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: t('screens.claude.list.retry') }));
    expect(await screen.findByText(t('screens.claude.list.claude'))).toBeInTheDocument();
  });

  it('offline shows the warning instead, and refetches on reconnect', async () => {
    const claude = fakeClaude([CONN_CLAUDE]);
    claude.list
      .mockRejectedValueOnce(new ClaudeLoadError(0))
      .mockRejectedValueOnce(new ClaudeLoadError(0));
    await setup({ claude });
    await screen.findByText(t('screens.claude.list.loadFailed'), {}, { timeout: 4000 });
    act(() => {
      onlineManager.setOnline(false);
    });
    expect(await screen.findByText(t('screens.claude.list.offlineLoad'))).toBeInTheDocument();
    act(() => {
      onlineManager.setOnline(true);
    });
    expect(await screen.findByText(t('screens.claude.list.claude'))).toBeInTheDocument();
  });

  it('cold offline load: shows the warning at once and refetches on reconnect', async () => {
    let online = false;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    const claude = fakeClaude([CONN_CLAUDE]);
    claude.list
      .mockRejectedValueOnce(new ClaudeLoadError(0))
      .mockRejectedValueOnce(new ClaudeLoadError(0));
    await setup({ claude });
    expect(onlineManager.isOnline()).toBe(false);
    expect(
      await screen.findByText(t('screens.claude.list.offlineLoad'), {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(t('screens.claude.list.loadFailed'))).toBeNull();
    online = true;
    act(() => {
      onlineManager.setOnline(true);
    });
    expect(await screen.findByText(t('screens.claude.list.claude'))).toBeInTheDocument();
  });

  it('a 401 on load invalidates me', async () => {
    const claude = fakeClaude();
    claude.list.mockRejectedValue(new ClaudeLoadError(401));
    const auth = fakeAuth();
    const { queryClient } = await setup({ claude, auth });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(
      () => {
        expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
      },
      { timeout: 4000 },
    );
  });
});

describe('Ligar ao Claude: privacy and a11y', () => {
  it('an identity switch drops the connections cache and never shows A rows to B', async () => {
    const other: Me = { ...FAKE_ME, userId: 'u-b', name: 'Pessoa B', email: 'b@example.com' };
    let current: Me = FAKE_ME;
    const auth = fakeAuth(() => Promise.resolve(current));
    const claude = fakeClaude();
    claude.list.mockImplementation(() =>
      Promise.resolve(current === FAKE_ME ? [CONN_CLAUDE] : [CONN_UNVERIFIED]),
    );
    const { queryClient } = await setup({ claude, auth });
    await screen.findByText(t('screens.claude.list.claude'));
    expect(connectionsKey[0]).not.toBe('me');
    expect(queryClient.getQueryData(connectionsKey)).toEqual([CONN_CLAUDE]);
    current = other;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: meKey });
    });
    await waitFor(() => {
      expect(screen.queryByText(t('screens.claude.list.claude'))).toBeNull();
    });
    // The cache is gone or holds only B's rows: never A's.
    expect(queryClient.getQueryData(connectionsKey)).not.toContainEqual(CONN_CLAUDE);
    await screen.findByText(t('screens.claude.list.unverified'));
    expect(screen.queryByText(t('screens.claude.list.claude'))).toBeNull();
  });

  it('axe clean with rows', async () => {
    await setup({ claude: fakeClaude([CONN_CLAUDE, CONN_UNVERIFIED]) });
    await screen.findAllByText(/^Ligado em /);
    const res = await axe.run(document.body, axeOpts);
    expect(res.violations).toEqual([]);
  });
});
