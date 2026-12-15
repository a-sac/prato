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
import { weekStarts } from '@/screens/Semana';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeRecipes } from '@/test/fake-recipes';
import { fakeWeek, weekFor } from '@/test/fake-week';
import type { WeekApi, WeekCell } from '@/week/api';
import { dayLabel } from '@/week/DayCard';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const starts = weekStarts(Date.now());
const day0 = starts.this;
const day1 = new Date(Date.parse(`${starts.this}T00:00:00Z`) + 86_400_000)
  .toISOString()
  .slice(0, 10);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

async function setup(week: WeekApi) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', '/semana'] });
  const router = createAppRouter({
    history,
    queryClient,
    auth: fakeAuth(FAKE_ME),
    week,
    recipes: fakeRecipes(),
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
}

const main = () => within(screen.getByRole('main'));
const lower = (s: string) => s.toLocaleLowerCase('pt-PT');
const openLabel = (meal: string, date: string) =>
  t('screens.week.guests.openFor', { meal: lower(meal), day: dayLabel(date) });
const dinner = () => t('screens.week.dinner');
const lunch = () => t('screens.week.lunch');
const g = (over = {}) => ({
  date: day0,
  meal: 'dinner' as const,
  adults: 2,
  children: 1,
  scale: 1,
  label: null,
  ...over,
});

describe('guests (036c AC12)', () => {
  it('shows chips (plural, singular, note) to everyone', async () => {
    const week = fakeWeek({
      [starts.this]: weekFor(starts.this, {
        guests: [g({ label: 'Jantar de anos' }), g({ meal: 'lunch', adults: 1, children: 0 })],
      }),
    });
    await setup(week);
    expect(
      await main().findByText('Convidados: 2 adultos e 1 criança · Jantar de anos'),
    ).toBeVisible();
    expect(main().getByText('Convidados: 1 adulto')).toBeVisible();
  });

  it('offers the button on shared and own individual home cells only', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    expect(await main().findByRole('button', { name: openLabel(lunch(), day0) })).toBeVisible();
    // Day 1 lunch: own individual cell (self = Ana) is the home cell; the lunch box is not.
    expect(main().getAllByRole('button', { name: openLabel(lunch(), day1) })).toHaveLength(1);
  });

  it('offers no button on another member individual cells or a second solo eater', async () => {
    const base = weekFor(starts.this);
    const solo = (date: string, owner: string, recipeId: string, suffix = owner): WeekCell => ({
      key: `${date}:dinner:individual:${suffix}`,
      date,
      meal: 'dinner' as const,
      kind: 'individual' as const,
      eaters: [owner],
      recipeId,
      leftoverOf: null,
      cooksFor: [],
      why: ['known'],
    });
    // Day 2 dinner: only B's (Rui) individual cell, the home cell. Day 3 dinner: B's cell is the
    // home cell (its key sorts first) and A's own cell is a second, non-home solo cell.
    const day2 = new Date(Date.parse(`${starts.this}T00:00:00Z`) + 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const day3 = new Date(Date.parse(`${starts.this}T00:00:00Z`) + 3 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const week = fakeWeek({
      [starts.this]: weekFor(starts.this, {
        meals: [
          ...base.meals,
          solo(day2, 'p-b', 'r-001'),
          solo(day3, 'p-b', 'r-001', 'p-0b'),
          solo(day3, 'p-a', 'r-002'),
        ],
      }),
    });
    await setup(week);
    await main().findByRole('button', { name: openLabel(lunch(), day0) });
    expect(main().queryAllByRole('button', { name: openLabel(dinner(), day2) })).toHaveLength(0);
    expect(main().queryAllByRole('button', { name: openLabel(dinner(), day3) })).toHaveLength(0);
  });

  it('validates on submit, saves, undoes and removes', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    await userEvent.click(await main().findByRole('button', { name: openLabel(dinner(), day0) }));
    const sheet = await screen.findByRole('dialog', { name: t('screens.week.guests.title') });
    expect(
      within(sheet).getByRole('button', { name: t('screens.week.guests.close') }),
    ).toBeVisible();
    expect(
      within(sheet).queryByRole('button', { name: t('screens.week.guests.remove') }),
    ).toBeNull();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);

    const adults = within(sheet).getByLabelText(t('screens.week.guests.adults'));
    const kids = within(sheet).getByLabelText(t('screens.week.guests.children'));
    await userEvent.selectOptions(adults, '0');
    await userEvent.click(
      within(sheet).getByRole('button', { name: t('screens.week.guests.save') }),
    );
    expect(await within(sheet).findByText(t('screens.week.guests.none'))).toBeVisible();
    expect(adults).toHaveFocus();
    expect(week.setGuests).not.toHaveBeenCalled();

    await userEvent.selectOptions(adults, '10');
    await userEvent.selectOptions(kids, '1');
    await userEvent.click(
      within(sheet).getByRole('button', { name: t('screens.week.guests.save') }),
    );
    expect(await within(sheet).findByText(t('screens.week.guests.tooMany'))).toBeVisible();

    await userEvent.selectOptions(adults, '2');
    await userEvent.type(
      within(sheet).getByLabelText(t('screens.week.guests.note')),
      ' Jantar de anos ',
    );
    await userEvent.click(
      within(sheet).getByRole('button', { name: t('screens.week.guests.save') }),
    );
    expect(week.setGuests).toHaveBeenCalledWith(
      starts.this,
      `${day0}:dinner:shared:all`,
      { adults: 2, children: 1, scale: 1, label: 'Jantar de anos' },
      1,
    );
    expect(await main().findByText(t('screens.week.guests.saved'))).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(main().getByText('Convidados: 2 adultos e 1 criança · Jantar de anos')).toBeVisible();
    await waitFor(() => {
      expect(main().getByRole('button', { name: openLabel(dinner(), day0) })).toHaveFocus();
    });

    await userEvent.click(main().getByRole('button', { name: t('screens.week.guests.undo') }));
    expect(week.setGuests).toHaveBeenLastCalledWith(
      starts.this,
      `${day0}:dinner:shared:all`,
      null,
      2,
    );
    await waitFor(() => {
      expect(main().queryByText(/Convidados: /)).toBeNull();
    });

    // Remove from the sheet when guests exist.
    await userEvent.click(main().getByRole('button', { name: openLabel(dinner(), day0) }));
    const again = await screen.findByRole('dialog');
    // Prefilled default is 1 adult.
    expect(within(again).getByLabelText(t('screens.week.guests.adults'))).toHaveValue('1');
    await userEvent.click(
      within(again).getByRole('button', { name: t('screens.week.guests.save') }),
    );
    await main().findByText('Convidados: 1 adulto');
    await userEvent.click(main().getByRole('button', { name: openLabel(dinner(), day0) }));
    const third = await screen.findByRole('dialog');
    await userEvent.click(
      within(third).getByRole('button', { name: t('screens.week.guests.remove') }),
    );
    expect(await main().findByText(t('screens.week.guests.removed'))).toBeVisible();
  });

  it('keeps a persistent live region next to the meal and announces into it', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    const opener = await main().findByRole('button', { name: openLabel(dinner(), day0) });
    const slot = () =>
      opener.closest('div.flex.items-start')?.nextElementSibling?.firstElementChild;
    const region = slot();
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();
    await userEvent.click(opener);
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(
      within(sheet).getByRole('button', { name: t('screens.week.guests.save') }),
    );
    await waitFor(() => {
      expect(region).toHaveTextContent(t('screens.week.guests.saved'));
    });
    // The very same element received the text (it was not re-mounted).
    expect(slot()).toBe(region);
    expect(region).toBeInTheDocument();
  });

  it('undoing a removal restores the previous guests', async () => {
    const week = fakeWeek({
      [starts.this]: weekFor(starts.this, { guests: [g({ label: 'Jantar de anos' })] }),
    });
    await setup(week);
    await userEvent.click(await main().findByRole('button', { name: openLabel(dinner(), day0) }));
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(
      within(sheet).getByRole('button', { name: t('screens.week.guests.remove') }),
    );
    expect(await main().findByText(t('screens.week.guests.removed'))).toBeVisible();
    expect(main().queryByText(/Convidados: /)).toBeNull();
    await userEvent.click(main().getByRole('button', { name: t('screens.week.guests.undo') }));
    expect(week.setGuests).toHaveBeenLastCalledWith(
      starts.this,
      `${day0}:dinner:shared:all`,
      { adults: 2, children: 1, scale: 1, label: 'Jantar de anos' },
      2,
    );
    expect(
      await main().findByText('Convidados: 2 adultos e 1 criança · Jantar de anos'),
    ).toBeVisible();
    await waitFor(() => {
      expect(main().queryByRole('button', { name: t('screens.week.guests.undo') })).toBeNull();
    });
  });

  it('offers Desfazer for at least 5 s, then drops it (DR-30)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    await userEvent.click(await main().findByRole('button', { name: openLabel(dinner(), day0) }));
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(
      within(sheet).getByRole('button', { name: t('screens.week.guests.save') }),
    );
    const undoName = { name: t('screens.week.guests.undo') };
    expect(await main().findByRole('button', undoName)).toBeVisible();
    // Move focus off the note so it may expire.
    await userEvent.click(document.body);
    act(() => {
      vi.advanceTimersByTime(4900);
    });
    expect(main().getByRole('button', undoName)).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(main().queryByRole('button', undoName)).toBeNull();
    expect(main().getByText('Convidados: 1 adulto')).toBeVisible();
  });

  it('does not drop Desfazer while it has focus', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    await userEvent.click(await main().findByRole('button', { name: openLabel(dinner(), day0) }));
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(
      within(sheet).getByRole('button', { name: t('screens.week.guests.save') }),
    );
    const undo = await main().findByRole('button', { name: t('screens.week.guests.undo') });
    act(() => {
      undo.focus();
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(undo).toBeVisible();
    act(() => {
      undo.blur();
    });
    expect(main().queryByRole('button', { name: t('screens.week.guests.undo') })).toBeNull();
  });

  it('closes on Escape', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    const opener = await main().findByRole('button', { name: openLabel(dinner(), day0) });
    await userEvent.click(opener);
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(opener).toHaveFocus();
    });
  });

  it('re-reads the week on a stale write and says so', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    week.setGuests.mockResolvedValueOnce({ ok: false, error: { status: 409, code: 'WEEK_STALE' } });
    await setup(week);
    await userEvent.click(await main().findByRole('button', { name: openLabel(dinner(), day0) }));
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(
      within(sheet).getByRole('button', { name: t('screens.week.guests.save') }),
    );
    expect(await within(sheet).findByText(t('screens.week.stale'))).toBeVisible();
    expect(week.get.mock.calls.length).toBeGreaterThan(1);
  });

  it('warns offline and does not save', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    await userEvent.click(await main().findByRole('button', { name: openLabel(dinner(), day0) }));
    const sheet = await screen.findByRole('dialog');
    onlineManager.setOnline(false);
    expect(await within(sheet).findByText(t('screens.week.guests.needsConnection'))).toBeVisible();
    const save = within(sheet).getByRole('button', { name: t('screens.week.guests.save') });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(save);
    expect(week.setGuests).not.toHaveBeenCalled();
  });
});
