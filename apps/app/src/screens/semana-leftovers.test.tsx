import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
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
import { dayLabel } from '@/week/DayCard';
import { parseWeekBody, type WeekCell, type WeekView } from '@/week/api';
import {
  cooksMoreLine,
  cooksMoreNextWeekLine,
  leftoverLabel,
  swapNotes,
} from '@/week/leftover-label';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const starts = weekStarts(Date.now());
const day = (n: number) =>
  new Date(Date.parse(`${starts.this}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

function mealAt(w: WeekView, i: number): WeekCell {
  const m = w.meals[i];
  if (!m) throw new Error('no meal');
  return m;
}

const cell = (date: string, meal: 'lunch' | 'dinner', over: Partial<WeekCell> = {}): WeekCell => ({
  key: `${date}:${meal}:shared:all`,
  date,
  meal,
  kind: 'shared',
  eaters: ['p-a', 'p-b'],
  recipeId: 'r-001',
  leftoverOf: null,
  cooksFor: [`${date}:${meal}:shared:all`],
  why: ['known'],
  ...over,
});

/** Dinner on day 0 (source) feeding Ana's lunch box on day 1, in the viewer's projection. */
function leftoverWeek(patch: Partial<WeekView> = {}, ageDays = 1): WeekView {
  const source = cell(day(0), 'dinner');
  const box: WeekCell = {
    key: `${day(ageDays)}:lunch:lunchbox:p-a`,
    date: day(ageDays),
    meal: 'lunch',
    kind: 'lunchbox',
    eaters: ['p-a'],
    recipeId: 'r-001',
    leftoverOf: source.key,
    cooksFor: [],
    why: ['known', 'leftover'],
  };
  return weekFor(starts.this, {
    meals: [{ ...source, cooksFor: [source.key, box.key] }, box],
    mine: { meals: [], adapted: [], fits: {} },
    leftoverRhythm: { fridgeDays: 3, useFreezer: false },
    ...patch,
  });
}

async function setup(week: ReturnType<typeof fakeWeek>) {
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

describe('leftover-label (032d)', () => {
  it('labels a fridge leftover from its dinner root, with the weekday in pt-PT', () => {
    const w = leftoverWeek();
    const box = mealAt(w, 1);
    const l = leftoverLabel(w, box);
    expect(l?.state).toBe('fridge');
    expect(l?.from.key).toBe('screens.week.leftoverFromDinner');
    expect(l && t(l.from.day)).toBe('segunda');
    expect(l && t(l.from.key, { day: t(l.from.day) })).toBe('Sobras do jantar de segunda');
  });

  it('maps a Sunday root and a lunch root to the exact weekday and meal', () => {
    const w = leftoverWeek();
    const sunday: WeekCell = { ...mealAt(w, 0), date: day(6), key: `${day(6)}:dinner:shared:all` };
    const box: WeekCell = { ...mealAt(w, 1), date: day(6), leftoverOf: sunday.key };
    const sun = leftoverLabel({ ...w, meals: [sunday, box] }, box);
    expect(sun && t(sun.from.key, { day: t(sun.from.day) })).toBe('Sobras do jantar de domingo');
    const lunchRoot: WeekCell = { ...sunday, meal: 'lunch', key: `${day(0)}:lunch:shared:all` };
    const lunchBox: WeekCell = { ...box, leftoverOf: lunchRoot.key };
    const l = leftoverLabel({ ...w, meals: [{ ...lunchRoot, date: day(0) }, lunchBox] }, lunchBox);
    expect(l && t(l.from.key, { day: t(l.from.day) })).toBe('Sobras do almoço de segunda');
  });

  it('is frozen only with the week snapshot freezer, a freezes dish and age <= 7', () => {
    const rhythm = { fridgeDays: 2, useFreezer: true };
    const base = leftoverWeek({ leftoverRhythm: rhythm }, 5);
    const box = mealAt(base, 1);
    expect(leftoverLabel(base, box)?.state).toBe('expired');
    const freezing = {
      ...base,
      recipes: {
        ...base.recipes,
        'r-001': { name: 'Feijoada teste', totalMinutes: 90, freezes: true as const },
      },
    };
    expect(leftoverLabel(freezing, box)?.state).toBe('frozen');
    // Judged with the snapshot, never anything else: no freezer in it -> expired.
    expect(
      leftoverLabel({ ...freezing, leftoverRhythm: { fridgeDays: 2, useFreezer: false } }, box)
        ?.state,
    ).toBe('expired');
  });

  it('has no label for a fresh cell or a link cut by the server', () => {
    const w = leftoverWeek();
    expect(leftoverLabel(w, mealAt(w, 0))).toBeNull();
    expect(leftoverLabel(w, { ...mealAt(w, 1), leftoverOf: null })).toBeNull();
  });

  it('counts "Fazer a mais" from the projected cooksFor and picks swap notes', () => {
    const w = leftoverWeek();
    const source = mealAt(w, 0);
    expect(cooksMoreLine(source)).toEqual({ key: 'screens.week.cooksMoreOne' });
    expect(cooksMoreLine({ ...source, cooksFor: ['a', 'b', 'c', source.key] })).toEqual({
      key: 'screens.week.cooksMore',
      vars: { n: 3 },
    });
    expect(cooksMoreLine({ ...source, cooksFor: [source.key] })).toBeNull();
    expect(swapNotes(source)).toEqual(['screens.week.swapSourceNote']);
    expect(swapNotes(mealAt(w, 1))).toEqual(['screens.week.swapLeftoverNote']);
    expect(swapNotes({ ...source, cooksFor: [source.key] })).toEqual([]);
  });
});

describe('Semana leftovers (032d AC9)', () => {
  it('shows Sobras, the origin line and Fazer a mais, axe clean', async () => {
    await setup(fakeWeek({ [starts.this]: leftoverWeek() }));
    expect(await main().findByText(t('screens.week.leftover'))).toBeVisible();
    expect(main().getByText('Sobras do jantar de segunda')).toBeVisible();
    expect(main().getByText(t('screens.week.cooksMoreOne'))).toBeVisible();
    const badge = main().getByText(t('screens.week.leftover'));
    expect(within(badge).getByTestId('leftover-icon')).toHaveAttribute('aria-hidden', 'true');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('shows "Do congelador" for a frozen leftover and a notice for an expired one', async () => {
    const frozen = leftoverWeek({ leftoverRhythm: { fridgeDays: 2, useFreezer: true } }, 5);
    frozen.recipes['r-001'] = { name: 'Feijoada teste', totalMinutes: 90, freezes: true };
    await setup(fakeWeek({ [starts.this]: frozen }));
    expect(await main().findByText(new RegExp(t('screens.week.frozen')))).toBeVisible();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    cleanup();
    const expired = leftoverWeek({ leftoverRhythm: { fridgeDays: 2, useFreezer: false } }, 5);
    await setup(fakeWeek({ [starts.this]: expired }));
    // Ana's own box: swappable, so the notice carries the imperative.
    const own = await main().findByText(t('screens.week.leftoverExpired'));
    expect(own.closest('[data-tone="warning"]')).not.toBeNull();
    expect(own.closest('[role="status"]')).not.toBeNull();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    cleanup();
    // Rui's view of the same box (another member's lunch box): no swap, so no instruction.
    const others = leftoverWeek({ leftoverRhythm: { fridgeDays: 2, useFreezer: false } }, 5);
    others.meals[1] = {
      ...mealAt(others, 1),
      eaters: ['p-b'],
      key: `${day(5)}:lunch:lunchbox:p-b`,
    };
    await setup(fakeWeek({ [starts.this]: others }));
    const notice = await main().findByText(t('screens.week.leftoverExpiredView'));
    expect(notice.closest('[data-tone="warning"]')).not.toBeNull();
    expect(main().queryByText(t('screens.week.leftoverExpired'))).toBeNull();
  });

  it('shows the swap notes in the sheet', async () => {
    const w = leftoverWeek();
    await setup(fakeWeek({ [starts.this]: w }));
    const lbl = t('screens.week.swap.swapFor', {
      meal: t('screens.week.dinner').toLocaleLowerCase('pt-PT'),
      day: dayLabel(day(0)),
    });
    await userEvent.click(await main().findByRole('button', { name: lbl }));
    const sheet = await screen.findByRole('dialog', { name: t('screens.week.swap.title') });
    expect(within(sheet).getByText(t('screens.week.swapSourceNote'))).toBeVisible();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('shows the leftover swap note when swapping the leftover row itself', async () => {
    const w = leftoverWeek();
    const box = mealAt(w, 1);
    // Make the box swappable by the viewer: a shared cell.
    w.meals[1] = { ...box, kind: 'shared', eaters: ['p-a', 'p-b'] };
    await setup(fakeWeek({ [starts.this]: w }));
    const lbl = t('screens.week.swap.swapFor', {
      meal: t('screens.week.lunch').toLocaleLowerCase('pt-PT'),
      day: dayLabel(day(1)),
    });
    await userEvent.click(await main().findByRole('button', { name: lbl }));
    const sheet = await screen.findByRole('dialog', { name: t('screens.week.swap.title') });
    expect(within(sheet).getByText(t('screens.week.swapLeftoverNote'))).toBeVisible();
  });
});

/** Sunday dinner of this week covers next Monday's lunch (a meal ahead); Monday lunch is carried in. */
function acrossWeek(): WeekView {
  const sunday = cell(day(6), 'dinner');
  const nextMon = `${day(7)}:lunch:shared:all`;
  const nextTue = `${day(8)}:lunch:shared:all`;
  const prevSun = { key: `${day(-1)}:dinner:shared:all`, date: day(-1), meal: 'dinner' as const };
  const carried = cell(day(0), 'lunch', {
    leftoverOf: prevSun.key,
    cooksFor: [],
    why: ['known', 'leftover'],
  });
  return weekFor(starts.this, {
    meals: [carried, { ...sunday, cooksFor: [sunday.key, nextMon, nextTue] }],
    carried: [prevSun],
    mine: { meals: [], adapted: [], fits: {} },
    leftoverRhythm: { fridgeDays: 3, useFreezer: false },
  });
}

describe('leftovers across weeks (032e)', () => {
  it('parses carried roots, and a missing key reads as none', () => {
    const w = acrossWeek();
    expect(parseWeekBody({ week: w })?.carried).toEqual(w.carried);
    const without: Record<string, unknown> = { ...w };
    delete without.carried;
    expect(parseWeekBody({ week: without })).not.toHaveProperty('carried');
    expect(() =>
      parseWeekBody({ week: { ...w, carried: [{ key: 'k', date: day(-1), meal: 'brunch' }] } }),
    ).toThrow();
  });

  it('labels a carried leftover with its root in the week before', () => {
    const w = acrossWeek();
    const l = leftoverLabel(w, mealAt(w, 0));
    expect(l?.state).toBe('fridge');
    expect(l && t(l.from.key, { day: t(l.from.day) })).toBe('Sobras do jantar de domingo');
    // Without the root (cut by the server), no label.
    expect(leftoverLabel({ ...w, carried: [] }, mealAt(w, 0))).toBeNull();
  });

  it('says how many of the extra meals are next week', () => {
    const w = acrossWeek();
    const sunday = mealAt(w, 1);
    expect(cooksMoreLine(sunday)).toEqual({ key: 'screens.week.cooksMore', vars: { n: 2 } });
    expect(cooksMoreNextWeekLine(w, sunday)).toEqual({
      key: 'screens.week.cooksMoreNextWeek',
      vars: { n: 2 },
    });
    expect(cooksMoreNextWeekLine(w, { ...sunday, cooksFor: sunday.cooksFor.slice(0, 2) })).toEqual({
      key: 'screens.week.cooksMoreNextWeekOne',
    });
    // Only this week's meals, or a leftover: no line.
    expect(
      cooksMoreNextWeekLine(w, { ...sunday, cooksFor: [sunday.key, mealAt(w, 0).key] }),
    ).toBeNull();
    expect(cooksMoreNextWeekLine(w, mealAt(w, 0))).toBeNull();
  });

  it('Semana shows the carried origin and the next-week line, axe clean', async () => {
    await setup(fakeWeek({ [starts.this]: acrossWeek() }));
    expect(await main().findByText('Sobras do jantar de domingo')).toBeVisible();
    expect(main().getByText(t('screens.week.cooksMoreNextWeek', { n: 2 }))).toBeVisible();
    expect(t('screens.week.cooksMoreNextWeek', { n: 2 })).toBe(
      'Inclui 2 refeições da próxima semana.',
    );
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });
});
