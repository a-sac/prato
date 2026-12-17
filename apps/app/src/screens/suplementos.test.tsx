import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { fakeAuth } from '@/test/fake-auth';
import { fakeItem, fakeSupplements } from '@/test/fake-supplements';

// Spec 025g: Eu → Suplementos and the Hoje card.

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const s = (k: string) => t(`screens.supplements.${k}` as never);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

async function setup(api = fakeSupplements(), path = '/eu/suplementos', title = s('title')) {
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const queryClient = createQueryClient();
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(), supplements: api });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: title });
  return api;
}

const A = () =>
  fakeItem('a', 'Suplemento A', 'dietitian', { dose: { amount: 2, unit: 'capsule' } });
const B = () => fakeItem('b', 'Suplemento B', 'self');

describe('Eu → Suplementos', () => {
  it('is reachable from Eu with a 44px row', async () => {
    await setup(fakeSupplements(), '/eu', t('nav.me'));
    const link = screen.getByRole('link', { name: s('row') });
    expect(link).toHaveAttribute('href', '/eu/suplementos');
    expect(link.className).toMatch(/min-h-11/);
  });

  it('shows the fixed line and an empty state that suggests no products', async () => {
    await setup();
    expect(await screen.findByText(s('intro'))).toBeInTheDocument();
    expect(await screen.findByText(s('emptyTitle'))).toBeInTheDocument();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000); // a full-screen axe pass; the 5s default is too tight under load

  it('lists in-plan items and puts the rest under "Fora do plano" with the neutral notes', async () => {
    await setup(fakeSupplements([A(), B()]));
    const plan = await screen.findByRole('region', { name: s('sections.plan') });
    expect(within(plan).getByText('Suplemento A')).toBeInTheDocument();
    expect(within(plan).getByText(/2 cápsulas/)).toBeInTheDocument();
    const outside = screen.getByRole('region', { name: s('sections.outside') });
    expect(within(outside).getByText('Suplemento B')).toBeInTheDocument();
    expect(within(outside).getByText(s('outsideNote'))).toBeInTheDocument();
    expect(within(outside).getByText(s('notInPlan'))).toBeInTheDocument();
    expect(within(outside).getByText(s('badge.self'))).toBeInTheDocument();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000); // a full-screen axe pass; the 5s default is too tight under load

  it('collapses stopped items under "Parados" and resumes one', async () => {
    const api = fakeSupplements([fakeItem('c', 'Suplemento C', 'self', {}, '2026-11-20')]);
    await setup(api);
    const summary = await screen.findByText(s('sections.stopped'));
    expect(summary.closest('details')).not.toHaveAttribute('open');
    const user = userEvent.setup();
    await user.click(summary);
    await user.click(
      screen.getByRole('button', {
        name: t('screens.supplements.resumeNamed', { name: 'Suplemento C' }),
      }),
    );
    await waitFor(() => {
      expect(api.update).toHaveBeenCalledWith('c', expect.anything(), 'self', null);
    });
  });

  it('adds an item with the chosen source', async () => {
    const api = await setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('add') }));
    await user.type(screen.getByLabelText(s('form.name')), '  Suplemento Z ');
    await user.type(screen.getByLabelText(s('form.dose')), '1,5');
    await user.selectOptions(screen.getByLabelText(s('form.unit')), 'tablet');
    await user.click(screen.getByRole('radio', { name: s('source.otherProfessional') }));
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    await waitFor(() => {
      expect(api.create).toHaveBeenCalledExactlyOnceWith(
        {
          name: 'Suplemento Z',
          dose: { amount: 1.5, unit: 'tablet' },
          timing: { at: 'anytime' },
          frequency: { kind: 'daily' },
        },
        'otherProfessional',
      );
    });
    expect(await screen.findByText('Suplemento Z')).toBeInTheDocument();
  });

  it('shows review notes on active self rows only, and says so after a save with a note (025i1)', async () => {
    const withNote = (
      id: string,
      name: string,
      source: 'self' | 'dietitian',
      stopped: string | null,
    ) => ({
      ...fakeItem(id, name, source, {}, stopped),
      review: { categories: ['iron' as const], conflicts: [] },
    });
    const api = fakeSupplements([
      withNote('n', 'Suplemento N', 'self', null),
      withNote('p', 'Suplemento P', 'dietitian', null),
      {
        ...withNote('s', 'Suplemento S', 'self', '2026-11-30'),
        review: { categories: ['iron'], conflicts: [] },
      },
      B(),
    ]);
    await setup(api);
    const user = userEvent.setup();
    const rows = await screen.findAllByRole('listitem');
    const row = (name: string) => {
      const found = rows.find((r) => r.textContent.includes(name));
      if (!found) throw new Error('row');
      return found;
    };
    expect(within(row('Suplemento N')).getByText(s('review.category'))).toBeInTheDocument();
    expect(within(row('Suplemento B')).queryByText(s('review.category'))).toBeNull();
    // The prescribed item carries no category note from the server; the stopped one is not shown.
    expect(screen.getAllByText(s('review.category'))).toHaveLength(2);
    api.create.mockResolvedValueOnce({
      ok: true,
      item: withNote('z', 'Ferro Z', 'self', null),
    });
    await user.click(screen.getByRole('button', { name: s('add') }));
    await user.type(screen.getByLabelText(s('form.name')), 'Ferro Z');
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(await screen.findByText(s('review.savedWithNote'))).toBeInTheDocument();
  });

  it('shows field errors without calling the API', async () => {
    const api = await setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('add') }));
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(await screen.findByText(s('errors.nameRequired'))).toBeInTheDocument();
    await user.type(screen.getByLabelText(s('form.name')), 'X');
    await user.type(screen.getByLabelText(s('form.dose')), '0');
    await user.selectOptions(screen.getByLabelText(s('form.unit')), 'mg');
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(await screen.findByText(s('errors.doseInvalid'))).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('focuses the first invalid field after a failed submit', async () => {
    await setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('add') }));
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(screen.getByLabelText(s('form.name'))).toHaveFocus();
    await user.type(screen.getByLabelText(s('form.name')), 'X');
    await user.type(screen.getByLabelText(s('form.dose')), '0');
    await user.selectOptions(screen.getByLabelText(s('form.unit')), 'mg');
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(screen.getByLabelText(s('form.dose'))).toHaveFocus();
  });

  it('says the dose is incomplete when only one of amount and unit is set', async () => {
    const api = await setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('add') }));
    await user.type(screen.getByLabelText(s('form.name')), 'X');
    await user.type(screen.getByLabelText(s('form.dose')), '5');
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(await screen.findByText(s('errors.doseIncomplete'))).toBeInTheDocument();
    await user.clear(screen.getByLabelText(s('form.dose')));
    await user.selectOptions(screen.getByLabelText(s('form.unit')), 'mg');
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(await screen.findByText(s('errors.doseIncomplete'))).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('weekday chips build a weekdays frequency', async () => {
    const api = await setup();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('add') }));
    await user.type(screen.getByLabelText(s('form.name')), 'Suplemento W');
    await user.selectOptions(screen.getByLabelText(s('form.frequency')), 'weekdays');
    await user.click(screen.getByRole('checkbox', { name: s('weekdayShort.wed') }));
    await user.click(screen.getByRole('checkbox', { name: s('weekdayShort.mon') }));
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    await waitFor(() => {
      expect(api.create).toHaveBeenCalledWith(
        expect.objectContaining({ frequency: { kind: 'weekdays', days: [0, 2] } }),
        'self',
      );
    });
  });

  it('stops an item with today as the date', async () => {
    const api = await setup(fakeSupplements([A()]));
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: t('screens.supplements.stopNamed', { name: 'Suplemento A' }),
      }),
    );
    await waitFor(() => {
      expect(api.update).toHaveBeenCalledWith(
        'a',
        expect.anything(),
        'dietitian',
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      );
    });
  });

  it('keeps keyboard focus and announces the status after Parar and Retomar', async () => {
    await setup(fakeSupplements([A()]));
    const user = userEvent.setup();
    const stop = await screen.findByRole('button', {
      name: t('screens.supplements.stopNamed', { name: 'Suplemento A' }),
    });
    stop.focus();
    await user.keyboard('{Enter}');
    // The row moved into the collapsed "Parados" group: focus lands on its summary.
    const summary = await screen.findByText(s('sections.stopped'));
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
    expect(screen.getByText(s('stoppedStatus'))).toBeInTheDocument();
    await user.keyboard('{Enter}');
    const resume = await screen.findByRole('button', {
      name: t('screens.supplements.resumeNamed', { name: 'Suplemento A' }),
    });
    resume.focus();
    await user.keyboard('{Enter}');
    const stopAgain = await screen.findByRole('button', {
      name: t('screens.supplements.stopNamed', { name: 'Suplemento A' }),
    });
    await waitFor(() => {
      expect(stopAgain).toHaveFocus();
    });
    expect(screen.getByText(s('resumedStatus'))).toBeInTheDocument();
  });

  it('treats a saved item with an unreadable response as saved and refetches', async () => {
    const api = fakeSupplements();
    api.create.mockImplementation(() => Promise.resolve({ ok: true, item: null }));
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('add') }));
    await user.type(screen.getByLabelText(s('form.name')), 'Suplemento Z');
    const calls = api.list.mock.calls.length;
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(await screen.findByText(s('form.saved'))).toBeInTheDocument();
    await waitFor(() => {
      expect(api.list.mock.calls.length).toBeGreaterThan(calls);
    });
  });

  it('deletes only after the confirmation dialog', async () => {
    const api = await setup(fakeSupplements([A()]));
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: t('screens.supplements.deleteNamed', { name: 'Suplemento A' }),
      }),
    );
    expect(api.remove).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(
      t('screens.supplements.deleteDialog.named', { name: 'Suplemento A' }),
    );
    await user.click(within(dialog).getByRole('button', { name: s('deleteDialog.confirm') }));
    await waitFor(() => {
      expect(api.remove).toHaveBeenCalledExactlyOnceWith('a');
    });
  });

  it('edits a stopped item and keeps its stoppedOn', async () => {
    const api = fakeSupplements([fakeItem('c', 'Suplemento C', 'self', {}, '2026-11-20')]);
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByText(s('sections.stopped')));
    await user.click(
      screen.getByRole('button', {
        name: t('screens.supplements.editNamed', { name: 'Suplemento C' }),
      }),
    );
    const name = screen.getByLabelText(s('form.name'));
    await user.clear(name);
    await user.type(name, 'Suplemento D');
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    await waitFor(() => {
      expect(api.update).toHaveBeenCalledWith(
        'c',
        expect.objectContaining({ name: 'Suplemento D' }),
        'self',
        '2026-11-20',
      );
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: s('add') })).toHaveFocus();
    });
  });

  it('maps a duplicateName server issue to the name field with focus', async () => {
    const api = fakeSupplements();
    api.create.mockResolvedValueOnce({
      ok: false,
      error: { status: 400 },
      issues: [{ code: 'duplicateName', path: 'name' }],
    });
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('add') }));
    await user.type(screen.getByLabelText(s('form.name')), 'Suplemento Z');
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(await screen.findByText(s('errors.nameTaken'))).toBeInTheDocument();
    expect(screen.getByLabelText(s('form.name'))).toHaveFocus();
  });

  it('shows the tooMany server issue as a form-level notice', async () => {
    const api = fakeSupplements();
    api.create.mockResolvedValueOnce({
      ok: false,
      error: { status: 400 },
      issues: [{ code: 'tooMany', path: '' }],
    });
    await setup(api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: s('add') }));
    await user.type(screen.getByLabelText(s('form.name')), 'Suplemento Z');
    await user.click(screen.getByRole('button', { name: s('form.save') }));
    expect(await screen.findByText(s('errors.tooMany'))).toBeInTheDocument();
  });

  it('clears the offline warning when the connection returns', async () => {
    await setup(fakeSupplements([A()]));
    await screen.findByText('Suplemento A');
    act(() => {
      onlineManager.setOnline(false);
    });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', {
        name: t('screens.supplements.stopNamed', { name: 'Suplemento A' }),
      }),
    );
    expect(screen.getAllByText(s('errors.offline')).length).toBeGreaterThan(0);
    act(() => {
      onlineManager.setOnline(true);
    });
    await waitFor(() => {
      expect(screen.queryByText(s('errors.offline'))).toBeNull();
    });
  });

  it('blocks writes offline with the notice', async () => {
    const api = await setup(fakeSupplements([A()]));
    await screen.findByText('Suplemento A');
    act(() => {
      onlineManager.setOnline(false);
    });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', {
        name: t('screens.supplements.stopNamed', { name: 'Suplemento A' }),
      }),
    );
    expect(api.update).not.toHaveBeenCalled();
    expect(screen.getAllByText(s('errors.offline')).length).toBeGreaterThan(0);
  });
});

describe('Eu → Suplementos cold offline', () => {
  it('shows the error state with retry when opened offline and the API rejects', async () => {
    onlineManager.setOnline(false);
    const api = fakeSupplements();
    api.list.mockRejectedValue(new Error('offline'));
    await setup(api);
    expect(
      await screen.findByRole('button', { name: t('states.error.retry') }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });
});

describe('Hoje → Suplementos card', () => {
  const hoje = (api: ReturnType<typeof fakeSupplements>) => setup(api, '/hoje', t('nav.today'));

  it('is absent when the list is empty', async () => {
    await hoje(fakeSupplements());
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: s('today.title') })).toBeNull();
    });
  });

  it('toggles taken, then clears by tapping again; skipped replaces taken', async () => {
    const api = await hoje(fakeSupplements([A()]));
    const user = userEvent.setup();
    const card = await screen.findByRole('region', { name: s('today.title') });
    const taken = within(card).getByRole('button', {
      name: t('screens.supplements.today.takenFor', { name: 'Suplemento A' }),
    });
    const skipped = within(card).getByRole('button', {
      name: t('screens.supplements.today.skippedFor', { name: 'Suplemento A' }),
    });
    expect(taken).toHaveAttribute('aria-pressed', 'false');
    expect(taken.className).toMatch(/min-h-11/);
    await user.click(taken);
    await waitFor(() => {
      expect(taken).toHaveAttribute('aria-pressed', 'true');
    });
    expect(api.setLog).toHaveBeenLastCalledWith('a', '2026-12-02', 'taken');
    await user.click(skipped);
    await waitFor(() => {
      expect(skipped).toHaveAttribute('aria-pressed', 'true');
    });
    expect(taken).toHaveAttribute('aria-pressed', 'false');
    await user.click(skipped);
    await waitFor(() => {
      expect(skipped).toHaveAttribute('aria-pressed', 'false');
    });
    expect(api.setLog).toHaveBeenLastCalledWith('a', '2026-12-02', null);
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000); // a full-screen axe pass; the 5s default is too tight under load

  it('groups conditional and as-needed items and shows the source badge', async () => {
    await hoje(
      fakeSupplements([
        A(),
        fakeItem('t', 'Suplemento T', 'otherProfessional', { frequency: { kind: 'trainingDays' } }),
        fakeItem('n', 'Suplemento N', 'self', { frequency: { kind: 'asNeeded' } }),
      ]),
    );
    const card = await screen.findByRole('region', { name: s('today.title') });
    expect(within(card).getByRole('heading', { name: s('today.conditional') })).toBeInTheDocument();
    expect(within(card).getByText(s('today.asNeeded')).closest('details')).not.toHaveAttribute(
      'open',
    );
    expect(within(card).getByText(s('badge.otherProfessional'))).toBeInTheDocument();
    expect(card).not.toHaveTextContent(/%|sequência|falhad/i);
  });

  it('disables the toggles offline and writes nothing', async () => {
    const api = await hoje(fakeSupplements([A()]));
    const card = await screen.findByRole('region', { name: s('today.title') });
    act(() => {
      onlineManager.setOnline(false);
    });
    const user = userEvent.setup();
    const taken = within(card).getByRole('button', {
      name: t('screens.supplements.today.takenFor', { name: 'Suplemento A' }),
    });
    expect(taken).toHaveAttribute('aria-disabled', 'true');
    await user.click(taken);
    expect(api.setLog).not.toHaveBeenCalled();
  });

  it('shows an alert when the write fails and keeps the old state', async () => {
    const api = fakeSupplements([A()]);
    api.setLog.mockResolvedValueOnce({ ok: false, error: { status: 500 }, issues: [] });
    await hoje(api);
    const user = userEvent.setup();
    const card = await screen.findByRole('region', { name: s('today.title') });
    const taken = within(card).getByRole('button', {
      name: t('screens.supplements.today.takenFor', { name: 'Suplemento A' }),
    });
    await user.click(taken);
    expect(await within(card).findByRole('alert')).toHaveTextContent(s('today.failed'));
    expect(taken).toHaveAttribute('aria-pressed', 'false');
  });
});
