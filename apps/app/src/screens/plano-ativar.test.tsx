import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { parsePlanState } from '@/plan/api';
import type { PlanActionFailure } from '@/plan/api';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakePlan, syntheticContent, syntheticVersion } from '@/test/fake-plan';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

type Fake = ReturnType<typeof fakePlan>;

async function setup(plan: Fake) {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  const history = createMemoryHistory({ initialEntries: ['/hoje', '/eu/plano'] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), plan });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 2, name: t('screens.plan.draft.title') });
  return { queryClient };
}

const ACTIVE = syntheticVersion({ version: 1, effectiveFrom: '2026-11-01' });
const DRAFT = syntheticVersion({ version: 2, rev: '2026-12-04T08:00:00.000Z' });
const button = () => screen.getByRole('button', { name: t('screens.plan.activate.action') });
const field = () => screen.getByLabelText(t('screens.plan.activate.since'));
const fail = (f: PlanActionFailure) =>
  vi.fn(() => Promise.resolve({ ok: false as const, failure: f }));

describe('activate (AC17)', () => {
  it('has the date field (default today, max today, min the active start) and the primary button', async () => {
    await setup(fakePlan({ active: ACTIVE, draft: DRAFT }));
    expect(field()).toHaveValue('2026-12-05');
    expect(field()).toHaveAttribute('max', '2026-12-05');
    expect(field()).toHaveAttribute('min', '2026-11-01');
    expect(field()).toHaveAccessibleDescription(t('screens.plan.activate.hint'));
    expect(button()).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('has no min without an active plan', async () => {
    await setup(fakePlan({ draft: DRAFT }));
    expect(field()).not.toHaveAttribute('min');
  });

  it('is aria-disabled and described when the draft has problems', async () => {
    const user = userEvent.setup();
    const content = syntheticContent({
      rules: [
        { kind: 'note', id: 'r1', text: 'a' },
        { kind: 'note', id: 'r1', text: 'b' },
      ],
    });
    const plan = fakePlan({ draft: syntheticVersion({ ...DRAFT, content }) });
    await setup(plan);
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveAccessibleDescription(t('screens.plan.activate.blockedProblems'));
    await user.click(button());
    expect(plan.activate).not.toHaveBeenCalled();
  });

  it('is aria-disabled and described when offline', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan);
    act(() => {
      onlineManager.setOnline(false);
    });
    await waitFor(() => {
      expect(button()).toHaveAttribute('aria-disabled', 'true');
    });
    expect(button()).toHaveAccessibleDescription(t('screens.plan.activate.offline'));
    await user.click(button());
    expect(plan.activate).not.toHaveBeenCalled();
  });

  it('reads "A ativar…" while pending and ignores a second tap', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    let settle: () => void = () => undefined;
    plan.activate.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = () => {
            resolve({ ok: true });
          };
        }),
    );
    await setup(plan);
    await user.click(button());
    const pending = await screen.findByRole('button', { name: t('screens.plan.activate.pending') });
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    await user.click(pending);
    expect(plan.activate).toHaveBeenCalledTimes(1);
    settle();
  });

  it('stays disabled while the refetch after a successful activation is in flight', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan);
    let release: () => void = () => undefined;
    plan.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => {
            resolve(parsePlanState(structuredClone(plan.state)));
          };
        }),
    );
    await user.click(button());
    await waitFor(() => {
      expect(plan.get).toHaveBeenCalledTimes(2);
    });
    const during = screen.getByRole('button', { name: t('screens.plan.activate.pending') });
    expect(during).toHaveAttribute('aria-disabled', 'true');
    await user.click(during);
    expect(plan.activate).toHaveBeenCalledTimes(1);
    release();
  });
});

describe('activate outcomes (AC18)', () => {
  it('200: sends version, rev and the chosen day, announces and shows the active plan', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ active: ACTIVE, draft: DRAFT });
    await setup(plan);
    fireEvent.change(field(), { target: { value: '2026-12-03' } });
    await user.click(button());
    expect(plan.activate).toHaveBeenCalledWith({
      version: 2,
      rev: '2026-12-04T08:00:00.000Z',
      effectiveFrom: '2026-12-03',
    });
    const status = await screen.findByText(
      t('screens.plan.activate.done', { date: '3 de dezembro de 2026' }),
    );
    expect(status.closest('[role="status"]')).not.toBeNull();
    expect(await screen.findByText(t('screens.plan.activeTitle'))).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: t('screens.plan.draft.title') })).toBeNull();
    await waitFor(() => {
      expect(status.closest('[role="status"]')).toHaveFocus();
    });
  });

  it.each([
    ['changed', 'screens.plan.activate.changed'],
    ['notFound', 'screens.plan.activate.notFound'],
  ] as const)('%s: announces and refetches', async (kind, key) => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.activate.mockImplementation(fail({ kind }));
    await setup(plan);
    await user.click(button());
    expect(await screen.findByText(t(key))).toBeInTheDocument();
    expect(plan.get).toHaveBeenCalledTimes(2);
  });

  it('announces nothing when the refetch after activating fails, and retries', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan);
    plan.get.mockRejectedValueOnce(new Error('offline'));
    await user.click(button());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(t('screens.plan.loadFailed'));
    expect(screen.queryByText(/Plano ativado/)).toBeNull();
    await user.click(screen.getByRole('button', { name: t('screens.plan.retry') }));
    expect(await screen.findByText(/Plano ativado/)).toBeInTheDocument();
  });

  it('PLAN_DATE_INVALID: shows the message on the field', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.activate.mockImplementation(fail({ kind: 'dateInvalid' }));
    await setup(plan);
    await user.click(button());
    expect(await screen.findByText(t('screens.plan.activate.dateInvalid'))).toBeInTheDocument();
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveAccessibleDescription(new RegExp(t('screens.plan.activate.dateInvalid')));
    expect(field()).toHaveFocus();
  });

  it('an emptied date is a field error without a request', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan);
    fireEvent.change(field(), { target: { value: '' } });
    await user.click(button());
    expect(await screen.findByText(t('screens.plan.activate.dateInvalid'))).toBeInTheDocument();
    expect(plan.activate).not.toHaveBeenCalled();
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveFocus();
    // A second tap with the same error moves focus back to the field again.
    button().focus();
    await user.click(button());
    await waitFor(() => {
      expect(field()).toHaveFocus();
    });
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('PLAN_DATE_BEFORE_ACTIVE: names the start of the current plan', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ active: ACTIVE, draft: DRAFT });
    plan.activate.mockImplementation(fail({ kind: 'beforeActive', activeFrom: '2026-11-01' }));
    await setup(plan);
    await user.click(button());
    expect(
      await screen.findByText(
        t('screens.plan.activate.beforeActive', { date: '1 de novembro de 2026' }),
      ),
    ).toBeInTheDocument();
  });

  it('PLAN_INVALID: shows the problems notice', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.activate.mockImplementation(fail({ kind: 'invalid' }));
    await setup(plan);
    await user.click(button());
    const notice = await screen.findByText(t('screens.plan.draft.problemsUnknown'));
    expect(notice.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByText(t('screens.plan.draft.problemsOne'))).toBeNull();
  });

  it('401 invalidates me', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.activate.mockImplementation(fail({ kind: 'unauthorized' }));
    const { queryClient } = await setup(plan);
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await user.click(button());
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
    });
  });

  it.each(['network', 'other'] as const)('%s: a generic alert, never server text', async (kind) => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.activate.mockImplementation(fail({ kind }));
    await setup(plan);
    await user.click(button());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(t('screens.plan.activate.failed'));
  });
});

describe('discard (AC19)', () => {
  const trigger = () => screen.getByRole('button', { name: t('screens.plan.discard.trigger') });

  it('asks first, with Cancelar focused, and discards nothing on cancel', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ active: ACTIVE, draft: DRAFT });
    await setup(plan);
    await user.click(trigger());
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(t('screens.plan.discard.title'));
    expect(dialog).toHaveTextContent(t('screens.plan.discard.body'));
    const cancel = screen.getByRole('button', { name: t('screens.plan.discard.cancel') });
    await waitFor(() => {
      expect(cancel).toHaveFocus();
    });
    await user.click(cancel);
    expect(plan.discard).not.toHaveBeenCalled();
  });

  it('discards, announces and shows the active plan', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ active: ACTIVE, draft: DRAFT });
    await setup(plan);
    await user.click(trigger());
    await user.click(
      await screen.findByRole('button', { name: t('screens.plan.discard.confirm') }),
    );
    expect(plan.discard).toHaveBeenCalledWith({ version: 2, rev: '2026-12-04T08:00:00.000Z' });
    const status = await screen.findByText(t('screens.plan.discard.done'));
    expect(status.closest('[role="status"]')).not.toBeNull();
    expect(await screen.findByText(t('screens.plan.activeTitle'))).toBeInTheDocument();
    await waitFor(() => {
      expect(status.closest('[role="status"]')).toHaveFocus();
    });
  });

  it('discarding the only plan shows the empty state', async () => {
    const user = userEvent.setup();
    await setup(fakePlan({ draft: DRAFT }));
    await user.click(trigger());
    await user.click(
      await screen.findByRole('button', { name: t('screens.plan.discard.confirm') }),
    );
    expect(await screen.findByText(t('screens.plan.empty.title'))).toBeInTheDocument();
  });

  it.each([
    ['changed', 'screens.plan.discard.changed'],
    ['notFound', 'screens.plan.discard.notFound'],
  ] as const)('%s uses the discard wording and refetches', async (kind, key) => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.discard.mockImplementation(fail({ kind }));
    await setup(plan);
    await user.click(trigger());
    await user.click(
      await screen.findByRole('button', { name: t('screens.plan.discard.confirm') }),
    );
    expect(await screen.findByText(t(key))).toBeInTheDocument();
    expect(plan.get).toHaveBeenCalledTimes(2);
  });

  it('announces nothing when the refetch after discarding fails, and retries', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ active: ACTIVE, draft: DRAFT });
    await setup(plan);
    plan.get.mockRejectedValueOnce(new Error('offline'));
    await user.click(trigger());
    await user.click(
      await screen.findByRole('button', { name: t('screens.plan.discard.confirm') }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(t('screens.plan.loadFailed'));
    expect(screen.queryByText(t('screens.plan.discard.done'))).toBeNull();
    await user.click(screen.getByRole('button', { name: t('screens.plan.retry') }));
    expect(await screen.findByText(t('screens.plan.discard.done'))).toBeInTheDocument();
    expect(await screen.findByText(t('screens.plan.activeTitle'))).toBeInTheDocument();
  });

  it('is axe clean with the section, an error and the dialog open', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ active: ACTIVE, draft: DRAFT });
    plan.activate.mockImplementation(fail({ kind: 'dateInvalid' }));
    await setup(plan);
    await user.click(button());
    await screen.findByText(t('screens.plan.activate.dateInvalid'));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    await user.click(trigger());
    await screen.findByRole('alertdialog');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });
});
