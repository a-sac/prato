import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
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
import { FAKE_OPTION, fakeWeek, weekFor } from '@/test/fake-week';
import { createWeekApi, parseOptionsBody, parseWeekBody } from '@/week/api';
import type { WeekApi, WeekView } from '@/week/api';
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
  return { week };
}

const main = () => within(screen.getByRole('main'));
const swapLabel = (meal: string, date: string) =>
  t('screens.week.swap.swapFor', { meal: meal.toLocaleLowerCase('pt-PT'), day: dayLabel(date) });
const lunch = () => t('screens.week.lunch');

describe('swap (033d AC9)', () => {
  it('opens the sheet, swaps a shared meal and undoes it', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    await userEvent.click(await main().findByRole('button', { name: swapLabel(lunch(), day0) }));
    const sheet = await screen.findByRole('dialog', { name: t('screens.week.swap.title') });
    expect(within(sheet).getByRole('button', { name: t('screens.week.swap.close') })).toBeVisible();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    const option = await within(sheet).findByRole('button', { name: new RegExp(FAKE_OPTION.name) });
    // The current dish is never offered.
    expect(within(sheet).queryByRole('button', { name: /Feijoada teste/ })).toBeNull();
    await userEvent.click(option);
    expect(week.swap).toHaveBeenCalledWith(starts.this, `${day0}:lunch:shared:all`, 'r-003', 1);
    expect(await main().findByText(t('screens.week.swap.swapped'))).toBeVisible();
    expect(await main().findByRole('link', { name: FAKE_OPTION.name })).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();

    await userEvent.click(await main().findByRole('button', { name: t('screens.week.swap.undo') }));
    expect(week.swap).toHaveBeenLastCalledWith(starts.this, `${day0}:lunch:shared:all`, 'r-001', 2);
    await waitFor(() => {
      expect(main().queryByText(t('screens.week.swap.swapped'))).toBeNull();
    });
    expect(main().getAllByRole('link', { name: 'Feijoada teste' }).length).toBeGreaterThan(0);
  }, 20_000); // a full-screen axe pass with the sheet open

  it('offers no undo where re-picking the previous recipe would not restore the meal', async () => {
    const base = weekFor(starts.this);
    const snack = `${day0}:afternoonSnack:p-a`;
    const lunchKey = `${day0}:lunch:shared:all`;
    const cases: { week: WeekView; meal: string; key: string }[] = [
      // A personal meal measured against the viewer's plan.
      {
        week: { ...base, mine: { ...base.mine, fits: { [snack]: 'within' } } },
        meal: t('screens.week.slots.afternoonSnack'),
        key: snack,
      },
      // A leftover: it would come back as a fresh cook.
      {
        week: {
          ...base,
          meals: base.meals.map((m) =>
            m.key === lunchKey ? { ...m, leftoverOf: `${day0}:dinner:shared:all` } : m,
          ),
        },
        meal: lunch(),
        key: lunchKey,
      },
    ];
    for (const c of cases) {
      const week = fakeWeek({ [starts.this]: c.week });
      await setup(week);
      await userEvent.click(await main().findByRole('button', { name: swapLabel(c.meal, day0) }));
      await userEvent.click(
        await screen.findByRole('button', { name: new RegExp(FAKE_OPTION.name) }),
      );
      expect(week.swap).toHaveBeenCalledWith(starts.this, c.key, FAKE_OPTION.id, 1);
      expect(await main().findByText(t('screens.week.swap.swapped'))).toBeVisible();
      expect(main().queryByRole('button', { name: t('screens.week.swap.undo') })).toBeNull();
      cleanup();
    }
  });

  it('offers no undo once the previous dish is no longer one of the options (AC9)', async () => {
    const week = fakeWeek(
      { [starts.this]: weekFor(starts.this) },
      { options: () => ({ ok: true, options: [FAKE_OPTION] }) },
    );
    await setup(week);
    await userEvent.click(await main().findByRole('button', { name: swapLabel(lunch(), day0) }));
    await userEvent.click(
      await screen.findByRole('button', { name: new RegExp(FAKE_OPTION.name) }),
    );
    expect(await main().findByText(t('screens.week.swap.swapped'))).toBeVisible();
    expect(main().queryByRole('button', { name: t('screens.week.swap.undo') })).toBeNull();
    // Undo availability comes with the swap answer: no second options read.
    expect(week.options).toHaveBeenCalledTimes(1);
  });

  it("offers swap on shared and own cells and own personal meals, never on the other member's", async () => {
    await setup(fakeWeek({ [starts.this]: weekFor(starts.this) }));
    await main().findByRole('button', { name: swapLabel(lunch(), day0) });
    // Own individual lunch on day 1, own personal snack on day 0.
    expect(main().getByRole('button', { name: swapLabel(lunch(), day1) })).toBeVisible();
    expect(
      main().getByRole('button', {
        name: swapLabel(t('screens.week.slots.afternoonSnack'), day0),
      }),
    ).toBeVisible();
    // One lunch swap on day 1: Rui's lunch box has none; the no-cook-time dinner has none.
    expect(main().getAllByRole('button', { name: swapLabel(lunch(), day1) })).toHaveLength(1);
    expect(
      main().queryByRole('button', { name: swapLabel(t('screens.week.dinner'), day1) }),
    ).toBeNull();
  });

  it('says so when there is nothing else that fits, and closes with Escape', async () => {
    const week = fakeWeek(
      { [starts.this]: weekFor(starts.this) },
      { options: () => ({ ok: true, options: [] }) },
    );
    await setup(week);
    const trigger = await main().findByRole('button', { name: swapLabel(lunch(), day0) });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const sheet = await screen.findByRole('dialog');
    expect(await within(sheet).findByText(t('screens.week.swap.noOptions'))).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(week.swap).not.toHaveBeenCalled();
  });

  it.each(['NOT_AN_OPTION', 'OTHERS_CELL'] as const)(
    'a refused pick (%s) keeps the sheet open with the message, fresh options and the week read again',
    async (code) => {
      let refuse = true;
      const week = fakeWeek(
        { [starts.this]: weekFor(starts.this) },
        {
          swap: () => (refuse ? { ok: false, error: { status: 409, code } } : undefined),
        },
      );
      await setup(week);
      await userEvent.click(await main().findByRole('button', { name: swapLabel(lunch(), day0) }));
      const sheet = await screen.findByRole('dialog');
      const calls = week.get.mock.calls.length;
      await userEvent.click(
        await within(sheet).findByRole('button', { name: new RegExp(FAKE_OPTION.name) }),
      );
      const message =
        code === 'NOT_AN_OPTION'
          ? t('screens.week.swap.notAnOption')
          : t('screens.week.swap.othersCell');
      const alert = await within(sheet).findByRole('alert');
      expect(alert).toHaveTextContent(message);
      // Focus stays in the sheet, on the message (the picked option may be gone).
      expect(alert).toHaveFocus();
      expect(screen.getByRole('dialog')).toBe(sheet);
      await waitFor(() => {
        expect(week.options).toHaveBeenCalledTimes(2);
      });
      await waitFor(() => {
        expect(week.get.mock.calls.length).toBeGreaterThan(calls);
      });
      // "Escolhe outra": another pick from the same sheet goes through and closes it.
      refuse = false;
      await userEvent.click(
        await within(sheet).findByRole('button', { name: new RegExp(FAKE_OPTION.name) }),
      );
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(await main().findByText(t('screens.week.swap.swapped'))).toBeVisible();
    },
  );

  it('confirms, offers "Desfazer" and reports errors next to the swapped meal, keyboard only', async () => {
    let failUndo = false;
    const week = fakeWeek(
      { [starts.this]: weekFor(starts.this) },
      { swap: () => (failUndo ? { ok: false, error: 'network' } : undefined) },
    );
    await setup(week);
    const trigger = await main().findByRole('button', { name: swapLabel(lunch(), day0) });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const option = await screen.findByRole('button', { name: new RegExp(FAKE_OPTION.name) });
    option.focus();
    await userEvent.keyboard('{Enter}');
    const done = await main().findByText(t('screens.week.swap.swapped'));
    // In the same day card as the meal, in a live region, not at the top of the page.
    const status = done.closest('[role="status"]');
    expect(status).toHaveAttribute('aria-live', 'polite');
    // The meal's own group (Almoço of that day) holds the note.
    const lunchGroup = trigger.closest('div.flex-col');
    expect(lunchGroup?.contains(done)).toBe(true);
    // The next tab stop after the meal's "Trocar" button is its "Desfazer".
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const undo = main().getByRole('button', { name: t('screens.week.swap.undo') });
    trigger.focus();
    await userEvent.tab();
    expect(undo).toHaveFocus();
    failUndo = true;
    await userEvent.keyboard('{Enter}');
    const alert = await waitFor(() => {
      const a = main()
        .getAllByRole('alert')
        .find((x) => x.textContent === t('screens.week.failed'));
      if (!a) throw new Error('no inline alert');
      return a;
    });
    expect(lunchGroup?.contains(alert)).toBe(true);
    // "Desfazer" is gone: focus is back on the meal's own "Trocar" button.
    expect(main().getByRole('button', { name: swapLabel(lunch(), day0) })).toHaveFocus();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000); // a full-screen axe pass

  it('keyboard only: opens the sheet and picks an option', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup(week);
    const trigger = await main().findByRole('button', { name: swapLabel(lunch(), day0) });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const option = await screen.findByRole('button', { name: new RegExp(FAKE_OPTION.name) });
    option.focus();
    await userEvent.keyboard('{Enter}');
    expect(week.swap).toHaveBeenCalledTimes(1);
  });
});

describe('own badges (033d)', () => {
  it('shows "Adaptado" and the plan fit only on the viewer\'s own meals', async () => {
    const base = weekFor(starts.this);
    const stored: WeekView = {
      ...base,
      mine: {
        ...base.mine,
        adapted: [`${day0}:lunch:shared:all`],
        fits: {
          [`${day0}:lunch:shared:all`]: 'within',
          [`${day1}:lunch:individual:p-a`]: 'outside',
          [`${day0}:afternoonSnack:p-a`]: 'unverified',
        },
      },
    };
    await setup(fakeWeek({ [starts.this]: stored }));
    expect(await main().findByText(t('screens.week.badges.adapted'))).toBeVisible();
    expect(main().getByText(t('screens.week.badges.within'))).toBeVisible();
    expect(main().getByText(t('screens.week.badges.outside'))).toBeVisible();
    expect(main().getByText(t('screens.week.badges.unverified'))).toBeVisible();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000); // a full-screen axe pass
});

describe('client contract (033d)', () => {
  it('parses own servings into adapted keys and refuses unknown fit codes', () => {
    const w = JSON.parse(JSON.stringify(weekFor(starts.this))) as Record<string, unknown> & {
      mine: Record<string, unknown>;
    };
    const servings = [
      { mealKey: 'k1', memberId: 'p-a', scale: 1, components: [] },
      {
        mealKey: 'k2',
        memberId: 'p-a',
        scale: 1,
        components: [{ foodId: 'f', qty: 1, unit: 'g' }],
      },
    ];
    const parsed = parseWeekBody({
      week: { ...w, mine: { ...w.mine, servings, fits: { k2: 'within' } } },
    });
    expect(parsed?.mine.adapted).toEqual(['k2']);
    expect(parsed?.mine.fits).toEqual({ k2: 'within' });
    expect(() =>
      parseWeekBody({ week: { ...w, mine: { ...w.mine, fits: { k: 'great' } } } }),
    ).toThrow();
    expect(parseOptionsBody({ options: [{ id: 'r', name: 'n', totalMinutes: 5 }] })).toEqual([
      { id: 'r', name: 'n', totalMinutes: 5 },
    ]);
    expect(() => parseOptionsBody({ options: [{ id: 'r' }] })).toThrow();
  });

  it('options and swap hit the documented URLs and map documented codes only', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const api = createWeekApi((url, init) => {
      calls.push({ url, ...(init ? { init } : {}) });
      return Promise.resolve(
        new Response(JSON.stringify({ code: 'MEAL_NOT_FOUND' }), { status: 404 }),
      );
    });
    expect(await api.options('2026-12-07', '2026-12-07:lunch:shared:all')).toEqual({
      ok: false,
      error: { status: 404, code: 'MEAL_NOT_FOUND' },
    });
    expect(await api.swap('2026-12-07', 'a:b', 'r-1', 3)).toEqual({
      ok: false,
      error: { status: 404, code: 'MEAL_NOT_FOUND' },
    });
    expect(calls[0]?.url).toBe(
      '/api/weeks/2026-12-07/meals/2026-12-07%3Alunch%3Ashared%3Aall/options',
    );
    expect(calls[1]?.url).toBe('/api/weeks/2026-12-07/meals/a%3Ab');
    expect(calls[1]?.init?.method).toBe('PATCH');
    expect(calls[1]?.init?.body).toBe(JSON.stringify({ recipeId: 'r-1', rev: 3 }));
  });
});
