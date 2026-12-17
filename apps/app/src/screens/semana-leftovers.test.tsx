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
import type { WeekCell, WeekView } from '@/week/api';
import { dayLabel } from '@/week/DayCard';
import { cooksMoreLine, leftoverLabel, swapNotes } from '@/week/leftover-label';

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
    expect(l && t(l.from.day)).toMatch(/^(segunda|terça|quarta|quinta|sexta|sábado|domingo)$/);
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
    expect(main().getByText(/^Sobras do jantar de /)).toBeVisible();
    expect(main().getByText(t('screens.week.cooksMoreOne'))).toBeVisible();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });

  it('shows "Do congelador" for a frozen leftover and a notice for an expired one', async () => {
    const frozen = leftoverWeek({ leftoverRhythm: { fridgeDays: 2, useFreezer: true } }, 5);
    frozen.recipes['r-001'] = { name: 'Feijoada teste', totalMinutes: 90, freezes: true };
    await setup(fakeWeek({ [starts.this]: frozen }));
    expect(await main().findByText(new RegExp(t('screens.week.frozen')))).toBeVisible();
    cleanup();
    await setup(
      fakeWeek({
        [starts.this]: leftoverWeek({ leftoverRhythm: { fridgeDays: 2, useFreezer: false } }, 5),
      }),
    );
    expect(await main().findByText(t('screens.week.leftoverExpired'))).toBeVisible();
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
  });
});
