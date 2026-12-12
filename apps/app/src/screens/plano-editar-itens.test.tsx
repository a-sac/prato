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
import { fakePlan, syntheticContent, syntheticVersion } from '@/test/fake-plan';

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
const e = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.plan.editor.${key}` as 'screens.plan.editor.save', vars);
const save = () => screen.getByRole('button', { name: t('screens.plan.editor.save') });
const sent = (plan: Fake) => {
  const call = plan.edit.mock.calls[0];
  if (!call) throw new Error('no edit sent');
  return call[0];
};

describe('entry points (AC20/AC24)', () => {
  it('lists groups and rules with edit links and add links', async () => {
    await setup(fakePlan({ draft: DRAFT }), '/eu/plano', '/eu');
    const link = await screen.findByRole('link', {
      name: t('screens.plan.edit.itemName', { nome: 'Proteína' }),
    });
    expect(link).toHaveAttribute('href', '/eu/plano/editar/grupo/0');
    expect(screen.getByRole('link', { name: t('screens.plan.edit.addGroup') })).toHaveAttribute(
      'href',
      '/eu/plano/editar/grupo/nova',
    );
    expect(
      screen.getByRole('link', {
        name: t('screens.plan.edit.itemName', { nome: 'Beber água ao longo do dia' }),
      }),
    ).toHaveAttribute('href', '/eu/plano/editar/regra/0');
    expect(screen.getByRole('link', { name: t('screens.plan.edit.addRule') })).toHaveAttribute(
      'href',
      '/eu/plano/editar/regra/nova',
    );
  });
});

describe('group editor (AC24)', () => {
  it('adds a group with a slug id the person never sees', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    const { router } = await setup(plan, '/eu/plano/editar/grupo/nova');
    await user.type(await screen.findByLabelText(e('group.name')), 'Fruta fresca');
    await user.type(screen.getByLabelText(e('group.food')), 'Maçã');
    await user.type(screen.getByLabelText(e('group.grams')), '120,5');
    await user.type(screen.getByLabelText(e('group.measure')), '1 unidade');
    expect(document.body.textContent).not.toContain('fruta-fresca');
    await user.click(save());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/eu/plano');
    });
    expect(sent(plan).edit).toEqual({
      kind: 'group',
      index: null,
      item: {
        id: 'fruta-fresca',
        name: 'Fruta fresca',
        equivalents: [{ food: 'Maçã', grams: 120.5, measure: '1 unidade' }],
      },
    });
  }, 20_000);

  it('keeps the id of an existing group when the name changes', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, '/eu/plano/editar/grupo/1');
    const name = await screen.findByLabelText(e('group.name'));
    expect(name).toHaveValue('Cereais');
    await user.clear(name);
    await user.type(name, 'Pão e cereais');
    await user.click(save());
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).edit).toMatchObject({ kind: 'group', index: 1, item: { id: 'cereais' } });
  });

  it('shows an empty-food issue on the field and focuses it', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, '/eu/plano/editar/grupo/nova');
    await user.type(await screen.findByLabelText(e('group.name')), 'Fruta');
    await user.type(screen.getByLabelText(e('group.grams')), '100');
    await user.click(save());
    const food = screen.getByLabelText(e('group.food'));
    expect(plan.edit).not.toHaveBeenCalled();
    expect(food).toHaveFocus();
    expect(food).toHaveAccessibleDescription(t('screens.plan.issues.blank'));
    const results = await axe.run(document.body, axeOpts);
    expect(results.violations).toEqual([]);
  });

  it('shows a non-number in grams on its field', async () => {
    const user = userEvent.setup();
    await setup(fakePlan({ draft: DRAFT }), '/eu/plano/editar/grupo/nova');
    await user.type(await screen.findByLabelText(e('group.name')), 'Fruta');
    await user.type(screen.getByLabelText(e('group.food')), 'Maçã');
    await user.type(screen.getByLabelText(e('group.grams')), 'muito');
    await user.click(save());
    expect(screen.getByLabelText(e('group.grams'))).toHaveAccessibleDescription(
      t('screens.plan.issues.notFinite'),
    );
  });

  it('shows emptyGroup when the last equivalent is removed', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, '/eu/plano/editar/grupo/1');
    await user.click(await screen.findByRole('button', { name: e('group.removeRow', { n: 1 }) }));
    await user.click(save());
    expect(plan.edit).not.toHaveBeenCalled();
    const add = screen.getByRole('button', { name: e('group.add') });
    expect(add).toHaveFocus();
    expect(add).toHaveAccessibleDescription(t('screens.plan.issues.emptyGroup'));
  });

  it('adds and removes equivalent rows', async () => {
    const user = userEvent.setup();
    await setup(fakePlan({ draft: DRAFT }), '/eu/plano/editar/grupo/0');
    await user.click(await screen.findByRole('button', { name: e('group.add') }));
    expect(screen.getAllByLabelText(e('group.food'))).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: e('group.removeRow', { n: 3 }) }));
    expect(screen.getAllByLabelText(e('group.food'))).toHaveLength(2);
  });

  it('removes an unused group after confirming', async () => {
    const user = userEvent.setup();
    const content = syntheticContent({
      groups: [
        ...syntheticContent().groups,
        { id: 'fruta', name: 'Fruta', equivalents: [{ food: 'Maçã', grams: 100 }] },
      ],
    });
    const plan = fakePlan({ draft: syntheticVersion({ version: 2, content }) });
    await setup(plan, '/eu/plano/editar/grupo/2');
    await user.click(await screen.findByRole('button', { name: e('group.remove') }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(e('group.removeTitle'))).toBeVisible();
    expect(within(dialog).getByRole('button', { name: e('group.removeCancel') })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: e('group.removeConfirm') }));
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).edit).toEqual({ kind: 'group', index: 2, item: null });
  });

  it('says the group is still used when removing one a meal uses', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, '/eu/plano/editar/grupo/1');
    await user.click(await screen.findByRole('button', { name: e('group.remove') }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: e('group.removeConfirm') }));
    expect(await screen.findByText(t('screens.plan.issues.unknownGroupRemoving'))).toBeVisible();
    expect(plan.edit).not.toHaveBeenCalled();
  });

  it('says the group is used by a rule when only a rule uses it', async () => {
    const user = userEvent.setup();
    const base = syntheticContent();
    const content = syntheticContent({
      groups: [
        ...base.groups,
        { id: 'fruta', name: 'Fruta', equivalents: [{ food: 'Maçã', grams: 100 }] },
      ],
      rules: [
        {
          kind: 'count',
          id: 'r1',
          subject: { type: 'group', id: 'fruta' },
          per: 'day',
          min: 1,
          text: 'Fruta',
        },
      ],
    });
    const plan = fakePlan({ draft: syntheticVersion({ version: 2, content }) });
    await setup(plan, `/eu/plano/editar/grupo/${String(base.groups.length)}`);
    await user.click(await screen.findByRole('button', { name: e('group.remove') }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: e('group.removeConfirm') }));
    expect(
      await screen.findByText(t('screens.plan.issues.unknownGroupRemovingRule')),
    ).toBeVisible();
    expect(plan.edit).not.toHaveBeenCalled();
  });

  it('says the item is gone for an index outside the plan', async () => {
    await setup(fakePlan({ draft: DRAFT }), '/eu/plano/editar/grupo/9');
    expect(await screen.findByText(e('itemGone'))).toBeVisible();
  });
});

describe('rule editor (AC24)', () => {
  it('adds a count rule with the first unused rN', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    const { router } = await setup(plan, '/eu/plano/editar/regra/nova');
    await user.selectOptions(await screen.findByLabelText(e('rule.subject')), 'cereais');
    await user.selectOptions(screen.getByLabelText(e('rule.per')), 'week');
    await user.type(screen.getByLabelText(e('rule.min')), '2');
    await user.type(screen.getByLabelText(e('rule.max')), '4');
    await user.type(screen.getByLabelText(e('rule.text')), 'Cereais integrais');
    await user.click(save());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/eu/plano');
    });
    expect(sent(plan).edit).toEqual({
      kind: 'rule',
      index: null,
      item: {
        kind: 'count',
        id: 'r2',
        subject: { type: 'group', id: 'cereais' },
        per: 'week',
        min: 2,
        max: 4,
        text: 'Cereais integrais',
      },
    });
  });

  it('adds a note with only a text', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, '/eu/plano/editar/regra/nova');
    await user.selectOptions(await screen.findByLabelText(e('rule.kind')), 'note');
    expect(screen.queryByLabelText(e('rule.min'))).toBeNull();
    await user.type(screen.getByLabelText(e('rule.text')), 'Mastigar devagar');
    await user.click(save());
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).edit).toEqual({
      kind: 'rule',
      index: null,
      item: { kind: 'note', id: 'r2', text: 'Mastigar devagar' },
    });
  });

  it('shows a tag subject read-only', async () => {
    const content = syntheticContent({
      rules: [
        {
          kind: 'count',
          id: 'r1',
          subject: { type: 'tag', id: 'peixe' },
          per: 'week',
          min: 2,
          text: 'Peixe',
        },
      ],
    });
    await setup(
      fakePlan({ draft: syntheticVersion({ version: 2, content }) }),
      '/eu/plano/editar/regra/0',
    );
    expect(await screen.findByText(e('rule.tag', { id: 'peixe' }))).toBeVisible();
    expect(screen.queryByLabelText(e('rule.subject'))).toBeNull();
  });

  it('asks for a bound, and for whole numbers, on the field', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, '/eu/plano/editar/regra/nova');
    await user.type(await screen.findByLabelText(e('rule.text')), 'Peixe');
    await user.click(save());
    const min = screen.getByLabelText(e('rule.min'));
    expect(min).toHaveFocus();
    expect(min).toHaveAccessibleDescription(t('screens.plan.issues.ruleNoBound'));
    await user.type(min, '1,5');
    await user.click(save());
    expect(min).toHaveAccessibleDescription(e('rule.wholeNumber'));
    expect(plan.edit).not.toHaveBeenCalled();
    const results = await axe.run(document.body, axeOpts);
    expect(results.violations).toEqual([]);
  });

  it('removes a rule after confirming', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    await setup(plan, '/eu/plano/editar/regra/0');
    await user.click(await screen.findByRole('button', { name: e('rule.remove') }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: e('rule.removeConfirm') }));
    await waitFor(() => {
      expect(plan.edit).toHaveBeenCalled();
    });
    expect(sent(plan).edit).toEqual({ kind: 'rule', index: 0, item: null });
  });

  it('keeps what was typed on a 409', async () => {
    const user = userEvent.setup();
    const plan = fakePlan({ draft: DRAFT });
    plan.edit.mockResolvedValueOnce({ ok: false, failure: { kind: 'changed' } });
    await setup(plan, '/eu/plano/editar/regra/nova');
    await user.selectOptions(await screen.findByLabelText(e('rule.kind')), 'note');
    await user.type(screen.getByLabelText(e('rule.text')), 'Mastigar devagar');
    await user.click(save());
    expect(await screen.findByText(e('changed'))).toBeVisible();
    expect(screen.getByLabelText(e('rule.text'))).toHaveValue('Mastigar devagar');
  });
});
