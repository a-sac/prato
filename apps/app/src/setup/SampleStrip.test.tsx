import { QueryClientProvider, useMutation } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeSample, fakeWeek } from '@/test/fake-week';
import { WeekLoadError, type SampleBody } from '@/week/api';
import { SAMPLE_REFRESH_MS, SampleStrip } from './SampleStrip';

vi.setConfig({ testTimeout: 30_000 });
afterEach(cleanup);

/** A write elsewhere on the step: resolves `{ ok }` like the prefs and context adapters. */
function Writer({ ok }: { ok: boolean }) {
  const m = useMutation({ mutationFn: () => Promise.resolve({ ok }) });
  return (
    <button
      type="button"
      onClick={() => {
        m.mutate();
      }}
    >
      {ok ? 'write-ok' : 'write-failed'}
    </button>
  );
}

async function setup(week: ReturnType<typeof fakeWeek> = fakeWeek(), strip = true) {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: ['/eu'] }),
    queryClient,
    auth: fakeAuth(FAKE_ME),
    week,
  });
  await router.load();
  const tree = (withStrip: boolean) => (
    <QueryClientProvider client={queryClient}>
      <RouterContextProvider router={router}>
        {withStrip ? <SampleStrip /> : null}
        <Writer ok />
        <Writer ok={false} />
      </RouterContextProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(tree(strip));
  const mount = (withStrip: boolean) => {
    rerender(tree(withStrip));
  };
  return Object.assign(week, { mount });
}

const strip = () => screen.getByRole('region', { name: t('screens.setup.sample.label') });

describe('SampleStrip (028g AC15)', () => {
  it('shows the summary, 7 day markers and the shared dishes behind a disclosure', async () => {
    await setup();
    expect(
      await screen.findByText(t('screens.setup.sample.title.other', { n: 2 })),
    ).toBeInTheDocument();
    expect(screen.getByText(t('screens.setup.sample.filled', { n: 2, t: 3 }))).toBeInTheDocument();
    expect(
      screen.getByText(
        `${t('screens.setup.sample.known.one')} · ${t('screens.setup.sample.new.one')}`,
      ),
    ).toBeInTheDocument();
    // Markers: weekday initial + a filled or an empty icon (never colour alone).
    const markers = strip().querySelectorAll('[data-day]');
    expect(markers).toHaveLength(7);
    expect([...markers].map((m) => m.getAttribute('data-filled'))).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
      'false',
    ]);
    expect(markers[0]?.textContent).toBe(t('screens.setup.sample.initials.mon'));
    expect(markers[0]?.querySelector('svg')).not.toBeNull();
    expect(markers[1]?.querySelector('svg')).not.toBeNull();
    await userEvent.setup().click(screen.getByText(t('screens.setup.sample.show')));
    const list = within(strip()).getByRole('list', { name: t('screens.setup.sample.show') });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      t('screens.setup.sample.meal', {
        dia: t('weekdays.long.mon'),
        refeicao: t('screens.routine.meal.lower.lunch'),
        prato: 'Feijoada teste',
      }),
      t('screens.setup.sample.meal', {
        dia: t('weekdays.long.mon'),
        refeicao: t('screens.routine.meal.lower.dinner'),
        prato: 'Sopa simples',
      }),
      t('screens.setup.sample.mealEmpty', {
        dia: t('weekdays.long.wed'),
        refeicao: t('screens.routine.meal.lower.dinner'),
      }),
    ]);
    expect(screen.getByText(t('screens.setup.sample.note'))).toBeInTheDocument();
    expect(screen.queryByText(/€/)).toBeNull();
  });

  it('says 1 pessoa for a one-person household and counts its own meals, not shared ones', async () => {
    await setup(fakeWeek({}, { sample: () => fakeSample({ people: 1 }) }));
    expect(await screen.findByText(t('screens.setup.sample.title.one'))).toBeInTheDocument();
    expect(
      screen.getByText(t('screens.setup.sample.filledSolo', { n: 2, t: 3 })),
    ).toBeInTheDocument();
    expect(screen.queryByText(t('screens.setup.sample.filled', { n: 2, t: 3 }))).toBeNull();
  });

  it('shows the empty state when there is nothing to plan', async () => {
    await setup(fakeWeek({}, { sample: (): SampleBody => ({ empty: true }) }));
    expect(await screen.findByText(t('screens.setup.sample.empty'))).toBeInTheDocument();
    expect(screen.queryByText(t('screens.setup.sample.show'))).toBeNull();
  });

  it('a failed read is a warning (never an alert) that keeps the answers reassurance', async () => {
    const week = fakeWeek();
    week.sample.mockRejectedValue(new WeekLoadError(500));
    await setup(week);
    const failed = await screen.findByText(t('screens.setup.sample.failed'));
    expect(failed.closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
    expect(failed.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it(`refetches ${String(SAMPLE_REFRESH_MS)} ms after the last successful write, never after a failed one`, async () => {
    const week = await setup(fakeWeek());
    await screen.findByText(t('screens.setup.sample.title.other', { n: 2 }));
    expect(week.sample).toHaveBeenCalledTimes(1);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'write-failed' }));
    await new Promise((r) => setTimeout(r, SAMPLE_REFRESH_MS + 200));
    expect(week.sample).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'write-ok' }));
    await user.click(screen.getByRole('button', { name: 'write-ok' }));
    const at = Date.now();
    await waitFor(
      () => {
        expect(week.sample).toHaveBeenCalledTimes(2);
      },
      { timeout: 2000 },
    );
    expect(Date.now() - at).toBeGreaterThanOrEqual(SAMPLE_REFRESH_MS - 50);
    await new Promise((r) => setTimeout(r, SAMPLE_REFRESH_MS + 200));
    expect(week.sample).toHaveBeenCalledTimes(2);
  });

  it('a rate-limited refresh retries after retry-after and catches up without another write', async () => {
    const week = await setup(fakeWeek());
    await screen.findByText(t('screens.setup.sample.title.other', { n: 2 }));
    week.sample
      .mockRejectedValueOnce(new WeekLoadError(429, 1))
      .mockResolvedValueOnce(fakeSample({ people: 1 }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'write-ok' }));
    await waitFor(() => {
      expect(week.sample).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByText(t('screens.setup.sample.failed'))).toBeNull();
    expect(
      await screen.findByText(t('screens.setup.sample.title.one'), {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(week.sample).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(t('screens.setup.sample.failed'))).toBeNull();
  });

  it('a write just before unmounting still refreshes the next strip (no stale week)', async () => {
    const week = await setup(fakeWeek());
    await screen.findByText(t('screens.setup.sample.title.other', { n: 2 }));
    expect(week.sample).toHaveBeenCalledTimes(1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'write-ok' }));
    // "Continuar" well inside the refresh delay: the strip unmounts with the timer pending.
    week.mount(false);
    week.mount(true);
    await waitFor(() => {
      expect(week.sample).toHaveBeenCalledTimes(2);
    });
    await new Promise((r) => setTimeout(r, SAMPLE_REFRESH_MS + 200));
    expect(week.sample).toHaveBeenCalledTimes(2);
  });

  it('refetches on mount even with fresh cached data (writes while it was not mounted)', async () => {
    const week = await setup(fakeWeek());
    await screen.findByText(t('screens.setup.sample.title.other', { n: 2 }));
    week.mount(false);
    // An answer changed elsewhere (Eu → Preferências): no strip is listening.
    await userEvent.setup().click(screen.getByRole('button', { name: 'write-ok' }));
    await new Promise((r) => setTimeout(r, SAMPLE_REFRESH_MS + 200));
    expect(week.sample).toHaveBeenCalledTimes(1);
    week.mount(true);
    await waitFor(() => {
      expect(week.sample).toHaveBeenCalledTimes(2);
    });
  });

  it('is axe clean', async () => {
    await setup();
    await screen.findByText(t('screens.setup.sample.title.other', { n: 2 }));
    const results = await axe.run(document.body);
    expect(results.violations).toEqual([]);
  });
});
