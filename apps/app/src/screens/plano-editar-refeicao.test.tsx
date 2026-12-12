import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { takePlanFlash } from '@/plan/flash';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakePlan, syntheticVersion } from '@/test/fake-plan';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
  takePlanFlash();
});

type Fake = ReturnType<typeof fakePlan>;

async function setup(plan: Fake, path: string, from = '/eu/plano') {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  const history = createMemoryHistory({ initialEntries: ['/hoje', from, path] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), plan });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router };
}

const DRAFT = syntheticVersion({ version: 2, rev: '2026-12-04T08:00:00.000Z' });
const LUNCH = '/eu/plano/editar/refeicao/1';
const NEW = '/eu/plano/editar/refeicao/nova';
const save = () => screen.getByRole('button', { name: t('screens.plan.editor.save') });
const sent = (plan: Fake) => {
  const call = plan.edit.mock.calls[0];
  if (!call) throw new Error('no edit sent');
  return call[0];
};

describe('slot editor entry points (AC20, AC23)', () => {
  it('links each slot and an add link', async () => {
    await setup(fakePlan({ draft: DRAFT }), '/eu/plano', '/eu');
    const link = await screen.findByRole('link', {
      name: t('screens.plan.edit.slotEdit', { refeicao: t('screens.plan.kinds.lunch') }),
    });
    expect(link).toHaveAttribute('href', LUNCH);
    expect(screen.getByRole('link', { name: t('screens.plan.edit.addSlot') })).toHaveAttribute(
      'href',
      NEW,
    );
  });
});

describe('slot editor (AC23)', () => {
  it('prefills the slot and saves a changed portion count', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    const { router } = await setup(plan, LUNCH);
    expect(
      await screen.findByRole('heading', { level: 1, name: t('screens.plan.slot.title') }),
    ).toBeVisible();
    expect(screen.getByLabelText(t('screens.plan.slot.kind'))).toHaveValue('lunch');
    expect(screen.getByLabelText(t('screens.plan.slot.group'))).toHaveValue('proteina');
    const portions = screen.getByLabelText(t('screens.plan.slot.portions'));
    expect(portions).toHaveValue('3');
    expect(portions).toHaveAccessibleDescription(t('screens.plan.slot.portionsHint'));
    await user.clear(portions);
    await user.type(portions, '3,5');
    await user.click(save());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/eu/plano');
    });
    expect(sent(plan).edit).toMatchObject({
      kind: 'slot',
      index: 1,
      item: { kind: 'lunch', exchanges: [{ groupId: 'proteina', portions: 3.5 }] },
    });
    expect(await screen.findByText(t('screens.plan.editor.saved'))).toBeVisible();
  }, 20_000);

  it('adds a slot with a null index, a group row and a target', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, NEW);
    expect(
      await screen.findByRole('heading', { level: 1, name: t('screens.plan.slot.newTitle') }),
    ).toBeVisible();
    await user.selectOptions(screen.getByLabelText(t('screens.plan.slot.kind')), 'dinner');
    await user.click(screen.getByRole('button', { name: t('screens.plan.slot.addGroup') }));
    await user.clear(screen.getByLabelText(t('screens.plan.slot.portions')));
    await user.type(screen.getByLabelText(t('screens.plan.slot.portions')), '2');
    const kcal = within(
      screen.getByRole('group', { name: t('screens.plan.editor.macroLabels.kcal') }),
    );
    await user.type(kcal.getByLabelText(t('screens.plan.editor.min')), '500');
    await user.click(save());
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).edit).toMatchObject({
      kind: 'slot',
      index: null,
      item: {
        kind: 'dinner',
        dayTypes: ['rest', 'training'],
        exchanges: [{ groupId: 'proteina', portions: 2 }],
        targets: { kcal: { min: 500, max: 500 } },
      },
    });
  });

  it('removes a group row', async () => {
    const user = userEvent.setup();
    await setup(fakePlan({ draft: DRAFT }), LUNCH);
    await screen.findByLabelText(t('screens.plan.slot.group'));
    await user.click(
      screen.getByRole('button', { name: t('screens.plan.slot.removeRow', { n: 1 }) }),
    );
    expect(screen.queryByLabelText(t('screens.plan.slot.group'))).toBeNull();
  });

  it('shows a slot clash on the kind field and does not call the server', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, LUNCH);
    const kind = await screen.findByLabelText(t('screens.plan.slot.kind'));
    await user.selectOptions(kind, 'breakfast');
    await user.click(save());
    expect(plan.edit).not.toHaveBeenCalled();
    expect(kind).toHaveFocus();
    expect(kind).toHaveAccessibleDescription(t('screens.plan.issues.slotClash'));
  });

  it('shows the portion step issue on the portions field', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, LUNCH);
    const portions = await screen.findByLabelText(t('screens.plan.slot.portions'));
    await user.clear(portions);
    await user.type(portions, '1,3');
    await user.click(save());
    expect(plan.edit).not.toHaveBeenCalled();
    expect(portions).toHaveFocus();
    expect(portions).toHaveAccessibleDescription(
      `${t('screens.plan.issues.badStep')} ${t('screens.plan.slot.portionsHint')}`,
    );
  });

  it('requires a day type', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, LUNCH);
    await user.click(
      await screen.findByRole('checkbox', { name: t('screens.plan.editor.restDay') }),
    );
    await user.click(screen.getByRole('checkbox', { name: t('screens.plan.editor.trainingDay') }));
    await user.click(save());
    expect(plan.edit).not.toHaveBeenCalled();
    expect(await screen.findByText(t('screens.plan.issues.emptyDayTypes'))).toBeVisible();
  });

  it('removes a slot after confirming, with the cancel button focused first', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    const { router } = await setup(plan, LUNCH);
    await user.click(
      await screen.findByRole('button', { name: t('screens.plan.slot.removeSlot') }),
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: t('screens.plan.slot.removeTitle'),
    });
    expect(
      within(dialog).getByRole('button', { name: t('screens.plan.slot.removeCancel') }),
    ).toHaveFocus();
    await user.click(
      within(dialog).getByRole('button', { name: t('screens.plan.slot.removeConfirm') }),
    );
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/eu/plano');
    });
    expect(sent(plan).edit).toEqual({ kind: 'slot', index: 1, item: null });
  });

  it('has no remove button for a new slot, and explains a missing slot', async () => {
    await setup(fakePlan({ draft: DRAFT }), NEW);
    await screen.findByLabelText(t('screens.plan.slot.kind'));
    expect(screen.queryByRole('button', { name: t('screens.plan.slot.removeSlot') })).toBeNull();
    cleanup();
    await setup(fakePlan({ draft: DRAFT }), '/eu/plano/editar/refeicao/9');
    expect(await screen.findByText(t('screens.plan.slot.notFound'))).toBeVisible();
  });

  it('keeps the typed values on a 409', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.edit.mockResolvedValueOnce({ ok: false, failure: { kind: 'changed' } });
    await setup(plan, LUNCH);
    const notes = await screen.findByLabelText(t('screens.plan.slot.notes'));
    await user.type(notes, 'sem sal');
    await user.click(save());
    expect(await screen.findByText(t('screens.plan.editor.changed'))).toBeVisible();
    expect(notes).toHaveValue('sem sal');
  });

  it('is axe clean, with an error shown', async () => {
    const user = userEvent.setup();
    await setup(fakePlan({ draft: DRAFT }), LUNCH);
    const portions = await screen.findByLabelText(t('screens.plan.slot.portions'));
    await user.clear(portions);
    await user.type(portions, '1,3');
    await user.click(save());
    const result = await axe.run(document.body, axeOpts);
    expect(result.violations).toEqual([]);
  });
});
