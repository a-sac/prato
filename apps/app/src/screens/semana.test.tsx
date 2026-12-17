import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { meKey } from '@/auth/session';
import { markSignedOut } from '@/auth/continuation';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import type { RecipesApi } from '@/recipes/api';
import { createAppRouter } from '@/router';
import { weekStarts } from '@/screens/Semana';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakeRecipes } from '@/test/fake-recipes';
import { fakeWeek, weekFor } from '@/test/fake-week';
import { WeekLoadError, parseWeekBody } from '@/week/api';
import type { WeekApi, WeekView } from '@/week/api';
import { attendanceOf } from '@/week/attendance';
import { dayLabel } from '@/week/DayCard';
import { createWeekApi } from '@/week/api';
import { WEEK_POLL_MS } from '@/week/query';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const starts = weekStarts(Date.now());

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

async function setup({
  week = fakeWeek(),
  recipes = fakeRecipes(),
}: { week?: WeekApi; recipes?: RecipesApi } = {}) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', '/semana'] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), week, recipes });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return { week, queryClient };
}

const axeClean = async () => {
  expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
};
const main = () => within(screen.getByRole('main'));

describe('empty and no-recipes states (AC8)', () => {
  it('offers "Gerar semana" and generates the proposal', async () => {
    const week = fakeWeek();
    await setup({ week });
    expect(await main().findByText(t('screens.week.emptyTitle'))).toBeInTheDocument();
    expect(main().getByRole('link', { name: t('screens.recipes.weekLink') })).toHaveAttribute(
      'href',
      '/receitas',
    );
    await axeClean();
    await userEvent.click(await main().findByRole('button', { name: t('screens.week.generate') }));
    expect(week.generate).toHaveBeenCalledWith(starts.this, null);
    expect(await main().findByText(t('screens.week.proposal'))).toBeInTheDocument();
    expect(main().getByRole('button', { name: t('screens.week.approve') })).toBeInTheDocument();
  }, 20_000);

  it('shows the no-recipes state when the household has none', async () => {
    await setup({ recipes: fakeRecipes([]) });
    expect(await main().findByText(t('screens.week.noRecipesTitle'))).toBeInTheDocument();
    expect(main().getByRole('link', { name: t('screens.week.addRecipe') })).toHaveAttribute(
      'href',
      '/receitas/nova',
    );
    expect(main().queryByRole('button', { name: t('screens.week.generate') })).toBeNull();
  });

  it('shows loading, not "Gerar semana", while the recipe count is unknown', async () => {
    const recipes = fakeRecipes();
    recipes.list = vi.fn(() => new Promise(() => undefined));
    await setup({ recipes });
    await waitFor(() => {
      expect(recipes.list).toHaveBeenCalled();
    });
    expect(main().queryByRole('button', { name: t('screens.week.generate') })).toBeNull();
    expect(main().queryByText(t('screens.week.emptyTitle'))).toBeNull();
  });

  it('a recipes error falls back to the generate button', async () => {
    const recipes = fakeRecipes();
    recipes.list = vi.fn(() => Promise.reject(new Error('x')));
    await setup({ recipes });
    expect(
      await main().findByRole('button', { name: t('screens.week.generate') }),
    ).toBeInTheDocument();
  });

  it('NO_RECIPES from the server switches to the no-recipes state', async () => {
    const week = fakeWeek(
      {},
      { generate: () => ({ ok: false, error: { status: 409, code: 'NO_RECIPES' } }) },
    );
    await setup({ week });
    await userEvent.click(await main().findByRole('button', { name: t('screens.week.generate') }));
    expect(await main().findByText(t('screens.week.noRecipesTitle'))).toBeInTheDocument();
  });
});

describe('proposal (AC8)', () => {
  it('week switch asks for the other Monday', async () => {
    const week = fakeWeek();
    await setup({ week });
    const group = main().getByRole('group', { name: t('screens.week.pickWeek') });
    expect(within(group).getByRole('button', { name: t('screens.week.thisWeek') })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.click(within(group).getByRole('button', { name: t('screens.week.nextWeek') }));
    await waitFor(() => {
      expect(week.get).toHaveBeenCalledWith(starts.next);
    });
  });

  it('renders day cards with meals, badges, chips and own meals', async () => {
    await setup({ week: fakeWeek({ [starts.this]: weekFor(starts.this) }) });
    const first = (
      await main().findAllByRole('heading', { level: 3, name: t('screens.week.lunch') })
    )[0];
    expect(first).toBeDefined();
    expect(main().getAllByText('Feijoada teste')[0]).toBeInTheDocument();
    expect(main().getByText(t('screens.week.badges.new'))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.badges.quick'))).toBeInTheDocument();
    expect(
      main().getAllByText(t('screens.week.attendance.label', { name: 'Ana', state: 'Casa' }))
        .length,
    ).toBeGreaterThan(0);
    expect(main().getByText(t('screens.week.yours'))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.slots.breakfast'))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.noPersonal'))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.noCookTime'))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.hiddenMeal', { name: 'Rui' }))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.onlyYou'))).toBeInTheDocument();
    await axeClean();
  });

  it('approving shows who is missing, then the week is approved', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup({ week });
    await userEvent.click(await main().findByRole('button', { name: t('screens.week.approve') }));
    expect(week.approve).toHaveBeenCalledWith(starts.this, 1, true);
    expect(
      await main().findByText(t('screens.week.waitingFor', { name: 'Rui' })),
    ).toBeInTheDocument();
    expect(main().getByText(t('screens.week.approvedSelf'))).toBeInTheDocument();
    expect(main().getByRole('button', { name: t('screens.week.undoApprove') })).toBeInTheDocument();
  });

  it('approve and undo announce their own status, never "A gerar a semana…"', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup({ week });
    const real =
      week.approve.getMockImplementation() ?? (() => Promise.reject(new Error('no impl')));
    let release: () => void = () => undefined;
    week.approve.mockImplementationOnce(
      (...args) =>
        new Promise((r) => {
          release = () => {
            r(real(...args));
          };
        }),
    );
    await userEvent.click(await main().findByRole('button', { name: t('screens.week.approve') }));
    expect(await main().findByText(t('screens.week.approving'))).toBeInTheDocument();
    expect(main().queryByText(t('screens.week.generating'))).toBeNull();
    release();
    await main().findByRole('button', { name: t('screens.week.undoApprove') });
    week.approve.mockImplementationOnce(
      (...args) =>
        new Promise((r) => {
          release = () => {
            r(real(...args));
          };
        }),
    );
    await userEvent.click(main().getByRole('button', { name: t('screens.week.undoApprove') }));
    expect(await main().findByText(t('screens.week.undoing'))).toBeInTheDocument();
    expect(main().queryByText(t('screens.week.generating'))).toBeNull();
    release();
    await main().findByRole('button', { name: t('screens.week.approve') });
  });

  it('shows "Semana aprovada" once everyone approved', async () => {
    const w = weekFor(starts.this, { status: 'aprovada', listReady: true });
    w.members = w.members.map((m) => ({ ...m, approved: true }));
    await setup({ week: fakeWeek({ [starts.this]: w }) });
    expect(await main().findByText(t('screens.week.approved'))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.approvedHint'))).toBeInTheDocument();
  });

  it('shows the carried-leftovers drift notice (032e)', async () => {
    await setup({
      week: fakeWeek({ [starts.this]: weekFor(starts.this, { carryDrift: true }) }),
    });
    expect(await main().findByText(t('screens.week.carryDrift'))).toBeInTheDocument();
    expect(main().queryByText(t('screens.week.drift'))).toBeNull();
  });

  it('shows the drift and relaxed notices', async () => {
    await setup({
      week: fakeWeek({ [starts.this]: weekFor(starts.this, { drift: true, relaxed: true }) }),
    });
    expect(await main().findByText(t('screens.week.drift'))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.relaxed'))).toBeInTheDocument();
  });

  it('regenerate asks first and sends the current rev; keeping changes nothing', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup({ week });
    await userEvent.click(
      await main().findByRole('button', { name: t('screens.week.regenerate') }),
    );
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: t('screens.week.regenerateKeep') }),
    );
    expect(week.generate).not.toHaveBeenCalled();
    await userEvent.click(main().getByRole('button', { name: t('screens.week.regenerate') }));
    const again = await screen.findByRole('alertdialog');
    await userEvent.click(
      within(again).getByRole('button', { name: t('screens.week.regenerate') }),
    );
    await waitFor(() => {
      expect(week.generate).toHaveBeenCalledWith(starts.this, 1);
    });
  });

  it('a stale write says so and refreshes', async () => {
    const week = fakeWeek({ [starts.this]: weekFor(starts.this) });
    await setup({ week });
    await main().findByRole('button', { name: t('screens.week.approve') });
    week.weeks[starts.this] = weekFor(starts.this, { rev: 5 });
    await userEvent.click(main().getByRole('button', { name: t('screens.week.approve') }));
    expect(await main().findByText(t('screens.week.stale'))).toBeInTheDocument();
  });

  it('offline: generate and approve explain they need a connection', async () => {
    const week = fakeWeek();
    await setup({ week });
    onlineManager.setOnline(false);
    await userEvent.click(await main().findByRole('button', { name: t('screens.week.generate') }));
    expect(await main().findByText(t('screens.week.needsConnection'))).toBeInTheDocument();
    expect(week.generate).not.toHaveBeenCalled();
  });
});

describe('loading and error (AC8)', () => {
  it('shows a skeleton after 300 ms', async () => {
    const week = fakeWeek();
    week.get.mockImplementation(() => new Promise(() => undefined));
    await setup({ week });
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    expect(await screen.findByText(t('states.loading'))).toBeInTheDocument();
  });

  it('shows the error state with retry', async () => {
    const week = fakeWeek();
    week.get.mockRejectedValueOnce(new WeekLoadError(500));
    week.get.mockRejectedValueOnce(new WeekLoadError(500));
    await setup({ week });
    const retry = await screen.findByRole(
      'button',
      { name: t('states.error.retry') },
      { timeout: 4000 },
    );
    await userEvent.click(retry);
    expect(await main().findByText(t('screens.week.emptyTitle'))).toBeInTheDocument();
  });
});

describe('polling, session and past days (AC8)', () => {
  it('polls every 10 s so the other member approval shows without a reload', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const stored = weekFor(starts.this);
      stored.members = stored.members.map((m) => (m.isSelf ? { ...m, approved: true } : m));
      const week = fakeWeek({ [starts.this]: stored });
      await setup({ week });
      await main().findByText(t('screens.week.waitingFor', { name: 'Rui' }));
      const calls = week.get.mock.calls.length;
      week.weeks[starts.this] = weekFor(starts.this, {
        rev: 2,
        status: 'aprovada',
        members: stored.members.map((m) => ({ ...m, approved: true })),
      });
      await vi.advanceTimersByTimeAsync(WEEK_POLL_MS + 100);
      expect(week.get.mock.calls.length).toBeGreaterThan(calls);
      expect(await main().findByText(t('screens.week.approved'))).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a 401 on the week load invalidates the session', async () => {
    const week = fakeWeek();
    week.get.mockRejectedValue(new WeekLoadError(401));
    const { queryClient } = await setup({ week });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(
      () => {
        expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
      },
      { timeout: 4000 },
    );
  });

  it('hides past days without data, keeps today onwards and past days with meals', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-10T12:00:00Z'), toFake: ['Date'] });
    try {
      const start = '2026-12-07';
      await setup({ week: fakeWeek({ [start]: weekFor(start) }) });
      await main().findByRole('button', { name: t('screens.week.approve') });
      expect(main().queryByText(dayLabel('2026-12-09'))).toBeNull();
      expect(main().getByText(dayLabel('2026-12-07'))).toBeInTheDocument();
      expect(main().getByText(dayLabel('2026-12-10'))).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a 404 without a documented code is a load error, not an empty week', async () => {
    const api = createWeekApi(() => Promise.resolve(new Response('', { status: 404 })));
    await expect(api.get('2026-12-07')).rejects.toThrow();
  });

  it('a 404 with a documented code other than WEEK_NOT_FOUND is a load error', async () => {
    const mk = (code: string) =>
      createWeekApi(() => Promise.resolve(new Response(JSON.stringify({ code }), { status: 404 })));
    await expect(mk('WEEK_NOT_FOUND').get('2026-12-07')).resolves.toBeNull();
    await expect(mk('WEEK_OUT_OF_RANGE').get('2026-12-07')).rejects.toThrow();
  });
});

describe('strict parser and attendance', () => {
  it('rejects unknown codes and malformed bodies', () => {
    const ok = JSON.parse(JSON.stringify(weekFor(starts.this))) as WeekView;
    expect(parseWeekBody({ week: null })).toBeNull();
    expect(parseWeekBody({ week: ok })?.rev).toBe(1);
    expect(() => parseWeekBody({ week: { ...ok, status: 'x' } })).toThrow();
    expect(() =>
      parseWeekBody({ week: { ...ok, meals: [{ ...ok.meals[0], why: ['zzz'] }] } }),
    ).toThrow();
    expect(() => parseWeekBody({})).toThrow();
  });

  it('derives home, out and lunchbox from cells', () => {
    const w = weekFor(starts.this);
    const day1 = w.meals.filter((c) => c.date === w.meals[2]?.date && c.meal === 'lunch');
    expect(attendanceOf(day1, ['p-a', 'p-b', 'p-c'])).toEqual({
      'p-a': 'home',
      'p-b': 'lunchbox',
      'p-c': 'out',
    });
  });
});

describe('bank ideas (027f)', () => {
  const ideaWeek = (patch: Partial<WeekView> = {}) => {
    const w = weekFor(starts.this, patch);
    w.recipes = {
      ...w.recipes,
      'bank:arroz-de-pato': { name: 'Arroz de pato', totalMinutes: 40, bankId: 'arroz-de-pato' },
    };
    w.meals = w.meals.map((m) =>
      m.key === w.meals[0]?.key ? { ...m, recipeId: 'bank:arroz-de-pato', why: ['new'] } : m,
    );
    return w;
  };

  it('shows the idea badge, the link to the idea and the hint', async () => {
    await setup({ week: fakeWeek({ [starts.this]: ideaWeek() }) });
    const link = await main().findByRole('link', { name: 'Arroz de pato' });
    expect(link).toHaveAttribute('href', '/receitas/ideias/arroz-de-pato');
    expect(main().getByText(t('screens.week.badges.newIdea'))).toBeInTheDocument();
    expect(main().getByText(t('screens.week.ideas.hint.one'))).toBeInTheDocument();
    await axeClean();
  });

  const secondCell = (w: WeekView) => w.meals.filter((m) => m.recipeId !== null)[1];

  it('two different ideas read plural', async () => {
    const w = ideaWeek();
    w.recipes = {
      ...w.recipes,
      'bank:skyr-com-manga': { name: 'Skyr com manga', totalMinutes: 10, bankId: 'skyr-com-manga' },
    };
    const second = secondCell(w);
    expect(second).toBeDefined();
    w.meals = w.meals.map((m) =>
      m.key === second?.key ? { ...m, recipeId: 'bank:skyr-com-manga', why: ['new'] } : m,
    );
    await setup({ week: fakeWeek({ [starts.this]: w }) });
    expect(
      await main().findByText(t('screens.week.ideas.hint.other', { n: 2 })),
    ).toBeInTheDocument();
  });

  it('the same idea on two cells counts once', async () => {
    const w = ideaWeek();
    const second = secondCell(w);
    expect(second).toBeDefined();
    w.meals = w.meals.map((m) =>
      m.key === second?.key ? { ...m, recipeId: 'bank:arroz-de-pato', why: ['new'] } : m,
    );
    await setup({ week: fakeWeek({ [starts.this]: w }) });
    expect(await main().findByText(t('screens.week.ideas.hint.one'))).toBeInTheDocument();
    expect(main().queryByText(t('screens.week.ideas.hint.other', { n: 2 }))).toBeNull();
  });

  it('announces the singular adopted line when one idea was adopted', async () => {
    const week = fakeWeek({ [starts.this]: ideaWeek() });
    const real = week.approve.getMockImplementation();
    week.approve.mockImplementationOnce(async (...args) => {
      const r = await real?.(...args);
      return r?.ok ? { ...r, adopted: 1 } : (r ?? { ok: false, error: 'network' });
    });
    await setup({ week });
    await userEvent.click(await main().findByRole('button', { name: t('screens.week.approve') }));
    expect(await main().findByText(t('screens.week.ideas.adopted.one'))).toBeInTheDocument();
  });

  it('hides the hint once the viewer approved', async () => {
    const w = ideaWeek();
    w.members = w.members.map((m) => (m.isSelf ? { ...m, approved: true } : m));
    await setup({ week: fakeWeek({ [starts.this]: w }) });
    await main().findByRole('link', { name: 'Arroz de pato' });
    expect(main().queryByText(t('screens.week.ideas.hint.one'))).toBeNull();
  });

  it('after adoption the dish is a plain "Novo" linking to the recipe', async () => {
    const w = weekFor(starts.this);
    await setup({ week: fakeWeek({ [starts.this]: w }) });
    expect(await main().findByRole('link', { name: 'Feijoada teste' })).toHaveAttribute(
      'href',
      '/receitas/r-001',
    );
    expect(main().getByText(t('screens.week.badges.new'))).toBeInTheDocument();
    expect(main().queryByText(t('screens.week.badges.newIdea'))).toBeNull();
    expect(main().queryByText(t('screens.week.ideas.hint.one'))).toBeNull();
  });

  it('announces the adopted line after an approval that adopted ideas', async () => {
    const week = fakeWeek({ [starts.this]: ideaWeek() });
    const real = week.approve.getMockImplementation();
    week.approve.mockImplementationOnce(async (...args) => {
      const r = await real?.(...args);
      return r?.ok ? { ...r, adopted: 2 } : (r ?? { ok: false, error: 'network' });
    });
    await setup({ week });
    await userEvent.click(await main().findByRole('button', { name: t('screens.week.approve') }));
    expect(
      await main().findByText(t('screens.week.ideas.adopted.other', { n: 2 })),
    ).toBeInTheDocument();
    expect(
      main()
        .getByText(t('screens.week.ideas.adopted.other', { n: 2 }))
        .closest('[role="status"]'),
    ).not.toBeNull();
  });

  it('drops the adopted line when switching to the other week', async () => {
    const week = fakeWeek({ [starts.this]: ideaWeek() });
    const real = week.approve.getMockImplementation();
    week.approve.mockImplementationOnce(async (...args) => {
      const r = await real?.(...args);
      return r?.ok ? { ...r, adopted: 2 } : (r ?? { ok: false, error: 'network' });
    });
    await setup({ week });
    await userEvent.click(await main().findByRole('button', { name: t('screens.week.approve') }));
    await main().findByText(t('screens.week.ideas.adopted.other', { n: 2 }));
    await userEvent.click(main().getByRole('button', { name: t('screens.week.nextWeek') }));
    expect(main().queryByText(t('screens.week.ideas.adopted.other', { n: 2 }))).toBeNull();
  });
});
