import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { estimateKey, measurementsKey, profileKey } from '@/body/api';
import { issueMessage } from '@/body/issues';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeBody, fakeProfile } from '@/test/fake-body';

// Spec 025b2: Eu → Medições and Eu → Perfil para estimativas.

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const m = (k: string) => t(`screens.body.measurements.${k}` as never);
const e = (k: string) => t(`screens.body.estimates.${k}` as never);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

async function setup(
  api = fakeBody(),
  path = '/eu/medicoes',
  title = m('title'),
  auth = fakeAuth(),
) {
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const queryClient = createQueryClient();
  const router = createAppRouter({ history, queryClient, auth, body: api });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: title });
  return Object.assign(api, { queryClient, auth });
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('Eu → Medições', () => {
  it('is reachable from Eu with 44px rows to both screens', async () => {
    await setup(fakeBody(), '/eu', t('nav.me'));
    const a = screen.getByRole('link', { name: m('row') });
    const b = screen.getByRole('link', { name: e('row') });
    expect(a).toHaveAttribute('href', '/eu/medicoes');
    expect(b).toHaveAttribute('href', '/eu/estimativas');
    expect(a.className).toMatch(/min-h-11/);
    expect(b.className).toMatch(/min-h-11/);
  });

  it('shows an empty state, then adds an entry that appears in the list', async () => {
    const api = await setup();
    expect(await screen.findByText(m('emptyTitle'))).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: m('add') }));
    await user.type(screen.getByLabelText(m('weight')), '80,5');
    await user.click(screen.getByRole('button', { name: m('save') }));
    expect(await screen.findByText(m('saved'))).toBeInTheDocument();
    expect(api.save).toHaveBeenCalledWith(expect.any(String), { weightKg: 80.5 });
    expect(await screen.findByText(/80,5 kg/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: m('add') })).toHaveFocus();
  });

  it('rejects an empty or out-of-range entry with field messages and never calls the API', async () => {
    const api = await setup();
    const user = userEvent.setup();
    await screen.findByText(m('emptyTitle'));
    await user.click(screen.getByRole('button', { name: m('add') }));
    await user.click(screen.getByRole('button', { name: m('save') }));
    expect(await screen.findByText(t('screens.body.errors.empty'))).toBeInTheDocument();
    await user.type(screen.getByLabelText(m('weight')), '10');
    await user.click(screen.getByRole('button', { name: m('save') }));
    const field = screen.getByLabelText(m('weight'));
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.getByText(t('screens.body.errors.range', { min: 30, max: 250 })),
    ).toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000);

  it('lists entries, draws a plain trend and deletes after confirming', async () => {
    const entries = [
      { date: daysAgo(10), weightKg: 80, bodyFatPct: null, waistCm: null },
      { date: daysAgo(3), weightKg: 79.4, bodyFatPct: 20, waistCm: 85 },
    ];
    const api = await setup(fakeBody({ entries }));
    expect(await screen.findByRole('img', { name: /Peso: 2 registos/ })).toBeInTheDocument();
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const user = userEvent.setup();
    const [first] = screen.getAllByRole('button', { name: /Apagar medição de/ });
    await user.click(first ?? document.body);
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: m('deleteDialog.confirm') }));
    await waitFor(() => {
      expect(api.remove).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(m('deleted'))).toBeInTheDocument();
  }, 15_000);

  it('edits an entry without changing its date', async () => {
    const date = daysAgo(2);
    const api = await setup(
      fakeBody({ entries: [{ date, weightKg: 80, bodyFatPct: null, waistCm: null }] }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Editar medição de/ }));
    const w = screen.getByLabelText(m('weight'));
    await user.clear(w);
    await user.type(w, '81');
    expect(screen.getByLabelText(m('date'))).toBeDisabled();
    await user.click(screen.getByRole('button', { name: m('save') }));
    await waitFor(() => {
      expect(api.save).toHaveBeenCalledWith(date, { weightKg: 81 });
    });
  });

  it('says so when offline and does not call the API', async () => {
    const api = await setup();
    await screen.findByText(m('emptyTitle'));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: m('add') }));
    await user.type(screen.getByLabelText(m('weight')), '80');
    act(() => {
      onlineManager.setOnline(false);
    });
    await user.click(screen.getByRole('button', { name: m('save') }));
    expect(await screen.findByText(t('screens.body.errors.offline'))).toBeInTheDocument();
    expect(api.save).not.toHaveBeenCalled();
  });
});

describe('Eu → Perfil para estimativas', () => {
  it('asks for a profile first, with the fixed disclaimer', async () => {
    await setup(fakeBody(), '/eu/estimativas', e('title'));
    expect(await screen.findByText(e('card.needsProfile'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.body.disclaimer'))).toBeInTheDocument();
  });

  it('validates the profile locally and saves a valid one', async () => {
    const api = await setup(fakeBody(), '/eu/estimativas', e('title'));
    const user = userEvent.setup();
    await screen.findByText(e('card.needsProfile'));
    await user.click(screen.getByRole('button', { name: e('form.save') }));
    expect(api.saveProfile).not.toHaveBeenCalled();
    expect(screen.getByLabelText(e('form.birthYear'))).toHaveAttribute('aria-invalid', 'true');
    await user.selectOptions(screen.getByLabelText(e('form.sex')), 'male');
    await user.type(screen.getByLabelText(e('form.birthYear')), '1990');
    await user.type(screen.getByLabelText(e('form.height')), '180');
    await user.selectOptions(screen.getByLabelText(e('form.activity')), 'seated');
    await user.click(screen.getByRole('button', { name: e('form.save') }));
    expect(await screen.findByText(e('form.saved'))).toBeInTheDocument();
    expect(api.saveProfile).toHaveBeenCalledWith(
      expect.objectContaining({ sex: 'male', birthYear: 1990, heightCm: 180, trainingDay: [] }),
    );
  }, 15_000);

  it('shows needs-weight with a link to Medições', async () => {
    await setup(fakeBody({ profile: fakeProfile() }), '/eu/estimativas', e('title'));
    const link = await screen.findByRole('link', { name: e('card.needsWeight') });
    expect(link).toHaveAttribute('href', '/eu/medicoes');
  });

  it('shows ranges only, the label, methods on tap and the review switch', async () => {
    const entries = [{ date: daysAgo(1), weightKg: 80, bodyFatPct: null, waistCm: null }];
    const api = await setup(
      fakeBody({ entries, profile: fakeProfile() }),
      '/eu/estimativas',
      e('title'),
    );
    expect(await screen.findByText(e('card.label'))).toBeInTheDocument();
    expect(screen.getByText(/2450–3020 kcal/)).toBeInTheDocument();
    expect(screen.getByText(/2850–3540 kcal/)).toBeInTheDocument();
    expect(screen.getAllByText(/125–180 g de proteína/)).toHaveLength(2);
    expect(screen.getByText(t('screens.body.disclaimer'))).toBeInTheDocument();
    expect(screen.getByText(/Mifflin-St Jeor/)).toBeInTheDocument();
    const sw = screen.getByRole('switch', { name: e('card.reviewed') });
    expect(sw).not.toBeChecked();
    const user = userEvent.setup();
    await user.click(sw);
    await waitFor(() => {
      expect(api.setReview).toHaveBeenCalledWith(true);
    });
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: e('card.reviewed') })).toBeChecked();
    });
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 20_000);

  it('a profile change resets the review', async () => {
    const entries = [{ date: daysAgo(1), weightKg: 80, bodyFatPct: null, waistCm: null }];
    await setup(fakeBody({ entries, profile: fakeProfile() }), '/eu/estimativas', e('title'));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('switch', { name: e('card.reviewed') }));
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: e('card.reviewed') })).toBeChecked();
    });
    const h = screen.getByLabelText(e('form.height'));
    await user.clear(h);
    await user.type(h, '181');
    await user.click(screen.getByRole('button', { name: e('form.save') }));
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: e('card.reviewed') })).not.toBeChecked();
    });
  }, 20_000);

  it('adds and removes training sessions up to three', async () => {
    await setup(
      fakeBody({ profile: fakeProfile({ trainingDay: [], trainingDaysPerWeek: 0 }) }),
      '/eu/estimativas',
      e('title'),
    );
    const user = userEvent.setup();
    const add = await screen.findByRole('button', { name: e('form.addSession') });
    await user.click(add);
    await user.click(add);
    await user.click(add);
    expect(screen.queryByRole('button', { name: e('form.addSession') })).toBeNull();
    await user.click(
      screen.getByRole('button', {
        name: t('screens.body.estimates.form.removeSession', { n: 3 }),
      }),
    );
    expect(screen.getByRole('button', { name: e('form.addSession') })).toBeInTheDocument();
  });
});

describe('025b2 review fixes', () => {
  it('a network failure on save says so, not "check this field"', async () => {
    const api = await setup();
    api.save.mockRejectedValueOnce(new Error('offline'));
    const user = userEvent.setup();
    await screen.findByText(m('emptyTitle'));
    await user.click(screen.getByRole('button', { name: m('add') }));
    await user.type(screen.getByLabelText(m('weight')), '80');
    await user.click(screen.getByRole('button', { name: m('save') }));
    expect(await screen.findByText(t('screens.body.errors.failed'))).toBeInTheDocument();
    expect(screen.queryByText(t('screens.body.errors.generic'))).not.toBeInTheDocument();
  });

  it('badStep and range use a decimal comma', () => {
    expect(issueMessage({ code: 'badStep', path: 'weightKg', params: { step: 0.1 } })).toBe(
      t('screens.body.errors.step', { step: '0,1' }),
    );
    expect(issueMessage({ code: 'badStep', path: 'weightKg', params: { step: 0.1 } })).toContain(
      '0,1',
    );
    expect(
      issueMessage({ code: 'outOfBounds', path: 'waistCm', params: { min: 40.5, max: 200 } }),
    ).toContain('40,5');
  });

  it('moves focus into the form on open and to the first error on a failed submit', async () => {
    await setup();
    const user = userEvent.setup();
    await screen.findByText(m('emptyTitle'));
    await user.click(screen.getByRole('button', { name: m('add') }));
    expect(screen.getByLabelText(m('date'))).toHaveFocus();
    await user.type(screen.getByLabelText(m('weight')), '10');
    await user.click(screen.getByRole('button', { name: m('save') }));
    expect(screen.getByLabelText(m('weight'))).toHaveFocus();
  });

  it('focuses the weight field when editing', async () => {
    const entries = [{ date: daysAgo(1), weightKg: 80, bodyFatPct: null, waistCm: null }];
    await setup(fakeBody({ entries }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Editar/ }));
    expect(screen.getByLabelText(m('weight'))).toHaveFocus();
  });

  it('body-fat age counts from today, not from the weighing', async () => {
    const entries = [
      { date: daysAgo(20), weightKg: 80, bodyFatPct: null, waistCm: null },
      { date: daysAgo(30), weightKg: null, bodyFatPct: 20, waistCm: null },
    ];
    await setup(fakeBody({ entries, profile: fakeProfile() }), '/eu/estimativas', e('title'));
    expect(await screen.findByText(/Composição corporal de há 30 dias/)).toBeInTheDocument();
  });

  it('identity switch drops the previous member body data from the cache', async () => {
    const entries = [{ date: daysAgo(1), weightKg: 77.7, bodyFatPct: null, waistCm: null }];
    const api = await setup(fakeBody({ entries, profile: fakeProfile() }));
    const { queryClient, auth } = api;
    await screen.findByText(/77,7 kg/);
    queryClient.setQueryData(profileKey, fakeProfile());
    queryClient.setQueryData(estimateKey, { status: 'unavailable' });
    api.list.mockRejectedValue(new Error('offline'));
    auth.getMe.mockResolvedValue({ ...FAKE_ME, userId: 'u-b', email: 'b@example.com' });
    await queryClient.invalidateQueries({ queryKey: meKey });
    await waitFor(() => {
      expect(queryClient.getQueryData(profileKey)).toBeUndefined();
    });
    expect(queryClient.getQueryData(estimateKey)).toBeUndefined();
    expect(queryClient.getQueryData(measurementsKey)).toBeUndefined();
    expect(queryClient.getQueryData(meKey)).toMatchObject({ userId: 'u-b' });
    expect(screen.queryByText(/77,7 kg/)).not.toBeInTheDocument();
  });
});
