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

const ACTIVE = syntheticVersion({ version: 1, effectiveFrom: '2026-11-01' });
const DRAFT = syntheticVersion({ version: 2, rev: '2026-12-04T08:00:00.000Z' });
const METAS = '/eu/plano/editar/metas';
const GERAL = '/eu/plano/editar/geral';
const sent = (plan: Fake) => {
  const call = plan.edit.mock.calls[0];
  if (!call) throw new Error('no edit sent');
  return call[0];
};
const save = () => screen.getByRole('button', { name: t('screens.plan.editor.save') });
const group = (macro: string) =>
  screen.getByRole('group', {
    name: t(`screens.plan.editor.macroLabels.${macro}` as 'screens.plan.editor.macroLabels.kcal'),
  });

describe('entry points (AC20)', () => {
  it('shows edit links for an active plan and for a draft', async () => {
    await setup(fakePlan({ active: ACTIVE }), '/eu/plano', '/eu');
    expect(
      await screen.findByRole('heading', { name: t('screens.plan.edit.planTitle') }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: t('screens.plan.edit.daily') })).toHaveAttribute(
      'href',
      METAS,
    );
    expect(screen.getByRole('link', { name: t('screens.plan.edit.general') })).toHaveAttribute(
      'href',
      GERAL,
    );
    cleanup();
    await setup(fakePlan({ active: ACTIVE, draft: DRAFT }), '/eu/plano', '/eu');
    expect(await screen.findByRole('link', { name: t('screens.plan.edit.daily') })).toBeVisible();
  });

  it('offers to write the plan by hand when there is none', async () => {
    await setup(fakePlan(), '/eu/plano', '/eu');
    const link = await screen.findByRole('link', { name: t('screens.plan.edit.writeByHand') });
    expect(link).toHaveAttribute('href', METAS);
  });
});

describe('daily targets (AC21)', () => {
  it('prefills the form, and the estimate box is off by default', async () => {
    await setup(fakePlan({ active: ACTIVE }), METAS);
    expect(
      await screen.findByRole('heading', { level: 1, name: t('screens.plan.editor.dailyTitle') }),
    ).toBeVisible();
    const kcal = within(group('kcal'));
    expect(kcal.getByLabelText(t('screens.plan.editor.min'))).toHaveValue('1800');
    expect(kcal.getByLabelText(t('screens.plan.editor.max'))).toHaveValue('2000');
    expect(kcal.getByLabelText(t('screens.plan.editor.min'))).toHaveAttribute(
      'inputmode',
      'decimal',
    );
    expect(
      kcal.getByRole('checkbox', { name: t('screens.plan.editor.estimate') }),
    ).not.toBeChecked();
    const fibre = within(group('fibreG'));
    expect(fibre.getByLabelText(t('screens.plan.editor.min'))).toHaveValue('');
  });

  it('saves one edit with expect null on the first edit of the active plan, and returns', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ active: ACTIVE });
    const { router } = await setup(plan, METAS);
    const fat = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.fatG') }),
    );
    await user.type(fat.getByLabelText(t('screens.plan.editor.min')), '60,5');
    await user.click(save());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/eu/plano');
    });
    expect(plan.edit).toHaveBeenCalledTimes(1);
    const call = sent(plan);
    expect(call.expect).toBeNull();
    expect(call.edit).toMatchObject({
      kind: 'daily',
      daily: { rest: { fatG: { min: 60.5, max: 60.5 } } },
    });
    expect(await screen.findByText(t('screens.plan.editor.saved'))).toBeVisible();
    expect(
      screen.getByRole('heading', { level: 2, name: t('screens.plan.draft.title') }),
    ).toBeVisible();
  });

  it('sends the open draft as expect', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, METAS);
    await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.kcal') });
    await user.click(save());
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).expect).toEqual({ version: 2, rev: DRAFT.rev });
  });

  it('marks an estimate with its own flag', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, METAS);
    const fibre = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.fibreG') }),
    );
    await user.type(fibre.getByLabelText(t('screens.plan.editor.min')), '20');
    await user.type(fibre.getByLabelText(t('screens.plan.editor.max')), '30');
    await user.click(fibre.getByRole('checkbox'));
    await user.click(save());
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).edit).toMatchObject({
      daily: { rest: { fibreG: { min: 20, max: 30, estimated: true } } },
    });
  });

  it('adds a training block with the toggle', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, METAS);
    await user.click(
      await screen.findByRole('checkbox', { name: t('screens.plan.editor.training') }),
    );
    expect(
      screen.getByRole('heading', { level: 2, name: t('screens.plan.editor.trainingDay') }),
    ).toBeVisible();
    await user.click(save());
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).edit).toMatchObject({
      daily: { rest: { kcal: { min: 1800 } }, training: { kcal: { min: 1800, max: 2000 } } },
    });
  });

  it('shows a domain issue on its field, focuses it and does not call the server', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, METAS);
    const kcal = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.kcal') }),
    );
    const min = kcal.getByLabelText(t('screens.plan.editor.min'));
    await user.clear(min);
    await user.type(min, '100');
    await user.click(save());
    expect(plan.edit).not.toHaveBeenCalled();
    expect(min).toHaveFocus();
    expect(min).toHaveAttribute('aria-invalid', 'true');
    expect(min).toHaveAccessibleDescription('Usa um valor entre 800 e 6000.');
    expect(document.body.textContent).not.toContain('outOfBounds');
  });

  it('shows a non-number on its field', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, METAS);
    const protein = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.proteinG') }),
    );
    const max = protein.getByLabelText(t('screens.plan.editor.max'));
    await user.type(max, 'abc');
    await user.click(save());
    expect(plan.edit).not.toHaveBeenCalled();
    expect(max).toHaveFocus();
    expect(max).toHaveAccessibleDescription(t('screens.plan.issues.notFinite'));
  });

  it('shows the estimate-needs-a-range issue on the target', async () => {
    const user = userEvent.setup();
    await setup(fakePlan({ draft: DRAFT }), METAS);
    const kcal = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.kcal') }),
    );
    const max = kcal.getByLabelText(t('screens.plan.editor.max'));
    await user.clear(max);
    await user.click(kcal.getByRole('checkbox'));
    await user.click(save());
    expect(kcal.getByLabelText(t('screens.plan.editor.min'))).toHaveAccessibleDescription(
      t('screens.plan.issues.estimateNotRange'),
    );
  });

  it('shows warnings in the info tone without blocking', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, METAS);
    const kcal = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.kcal') }),
    );
    const min = kcal.getByLabelText(t('screens.plan.editor.min'));
    const max = kcal.getByLabelText(t('screens.plan.editor.max'));
    await user.clear(min);
    await user.clear(max);
    await user.type(min, '1000');
    expect(await screen.findByText(t('screens.plan.warnings.lowDailyEnergy'))).toBeVisible();
    await user.click(save());
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
  });

  it('keeps the typed values and explains a 409', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.edit.mockResolvedValueOnce({ ok: false, failure: { kind: 'changed' } });
    await setup(plan, METAS);
    const fat = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.fatG') }),
    );
    const min = fat.getByLabelText(t('screens.plan.editor.min'));
    await user.type(min, '55');
    await user.click(save());
    expect(await screen.findByText(t('screens.plan.editor.changed'))).toBeVisible();
    expect(min).toHaveValue('55');
  });

  it('refetches the plan after a 409 so the current version is shown', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.edit.mockResolvedValueOnce({ ok: false, failure: { kind: 'changed' } });
    await setup(plan, METAS);
    const fat = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.fatG') }),
    );
    await user.type(fat.getByLabelText(t('screens.plan.editor.min')), '55');
    const before = plan.get.mock.calls.length;
    await user.click(save());
    await screen.findByText(t('screens.plan.editor.changed'));
    await waitFor(() => {
      expect(plan.get.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it('shows the form notice for an issue outside the edited part', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.edit.mockResolvedValueOnce({
      ok: false,
      failure: { kind: 'rejected', issues: [{ code: 'badSlug', path: 'groups[0].id' }] },
    });
    await setup(plan, METAS);
    await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.kcal') });
    await user.click(save());
    expect(await screen.findByText(t('screens.plan.editor.failed'))).toBeVisible();
  });

  it('is aria-disabled and described when offline', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, METAS);
    await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.kcal') });
    onlineManager.setOnline(false);
    await waitFor(() => {
      expect(save()).toHaveAttribute('aria-disabled', 'true');
    });
    expect(save()).toHaveAccessibleDescription(t('screens.plan.editor.offline'));
    await user.click(save());
    expect(plan.edit).not.toHaveBeenCalled();
  });

  it('is axe clean with an error shown', async () => {
    const user = userEvent.setup();
    await setup(fakePlan({ draft: DRAFT }), METAS);
    const kcal = within(
      await screen.findByRole('group', { name: t('screens.plan.editor.macroLabels.kcal') }),
    );
    await user.clear(kcal.getByLabelText(t('screens.plan.editor.min')));
    await user.type(kcal.getByLabelText(t('screens.plan.editor.min')), '1');
    await user.click(save());
    const results = await axe.run(document.body, axeOpts);
    expect(results.violations).toEqual([]);
  });
});

describe('general (AC21)', () => {
  it('saves tolerance as a fraction and the notes', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ active: ACTIVE });
    await setup(plan, GERAL);
    const tol = await screen.findByLabelText(t('screens.plan.editor.tolerance'));
    expect(tol).toHaveAccessibleDescription(t('screens.plan.editor.toleranceHint'));
    await user.type(tol, '7,5');
    await user.type(screen.getByLabelText(t('screens.plan.editor.notes')), 'Beber água');
    await user.click(save());
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).edit).toEqual({
      kind: 'general',
      tolerancePct: 0.075,
      notes: 'Beber água',
    });
  });

  it('shows the bound in percent', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, GERAL);
    const tol = await screen.findByLabelText(t('screens.plan.editor.tolerance'));
    await user.type(tol, '30');
    await user.click(save());
    expect(plan.edit).not.toHaveBeenCalled();
    expect(tol).toHaveFocus();
    expect(tol).toHaveAccessibleDescription('Usa um valor entre 0 e 25. Se ficar vazio, usa 10%.');
  });

  it('shows tooLong on the notes', async () => {
    const user = userEvent.setup();
    await setup(fakePlan({ draft: DRAFT }), GERAL);
    const notes = await screen.findByLabelText(t('screens.plan.editor.notes'));
    await user.click(notes);
    await user.paste('x'.repeat(501));
    await user.click(save());
    expect(notes).toHaveAccessibleDescription('Usa no máximo 500 caracteres.');
    const results = await axe.run(document.body, axeOpts);
    expect(results.violations).toEqual([]);
  });
});
