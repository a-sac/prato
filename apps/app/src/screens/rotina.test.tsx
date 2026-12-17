import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { ContextLoadError, createContextApi } from '@/context/api';
import type { ContextApi, OpsResult } from '@/context/api';
import { contextKey } from '@/context/query';
import { RHYTHM_KINDS } from '@/context/rhythm';
import { HouseholdLoadError } from '@/household/api';
import type { HouseholdView } from '@/household/api';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { MEMBER_A, MEMBER_B, OWN_MARKER, fakeContext, syntheticContext } from '@/test/fake-context';
import { FAKE_SHARING, fakeHousehold } from '@/test/fake-household';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  document.title = '';
});

const VIEW: HouseholdView = {
  household: { id: 'h-1', name: null },
  members: [
    { id: MEMBER_B, displayName: 'Bruno', role: 'partner', isSelf: false, sharing: FAKE_SHARING },
    { id: MEMBER_A, displayName: 'Ana', role: 'owner', isSelf: true, sharing: FAKE_SHARING },
  ],
  invite: null,
};

async function setup<C extends ContextApi = ReturnType<typeof fakeContext>>({
  context = fakeContext() as unknown as C,
  view = VIEW,
  path = '/eu/rotina',
  householdApi,
  offline = false,
}: {
  context?: C;
  view?: HouseholdView;
  path?: string;
  householdApi?: ReturnType<typeof fakeHousehold>;
  offline?: boolean;
} = {}) {
  const queryClient = createQueryClient();
  if (offline) onlineManager.setOnline(false);
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const auth = fakeAuth(FAKE_ME);
  const household = householdApi ?? fakeHousehold({ ok: true }, view);
  const router = createAppRouter({ history, queryClient, auth, household, context });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient, context };
}

const ready = () =>
  screen.findByRole('heading', { level: 2, name: t('screens.routine.equipment.title') });
const chip = (name: string) => screen.getByRole('checkbox', { name });
const group = (meal: 'lunch' | 'dinner', day: string, who: string) =>
  screen.getByRole('group', {
    name: t('screens.routine.pattern.group', {
      refeicao: t(`screens.routine.meal.${meal}`),
      dia: day,
      nome: who,
    }),
  });
const patternRegion = () =>
  within(screen.getByRole('region', { name: t('screens.routine.pattern.title') }));
const rhythmRegion = () =>
  within(screen.getByRole('region', { name: t('screens.routine.rhythm.title') }));
const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

function failing(result: OpsResult) {
  const ctx = fakeContext();
  ctx.householdOps.mockImplementation(() => Promise.resolve(result));
  return ctx;
}

describe('entry and layout (AC1, AC2)', () => {
  it('Eu has the row under Casa; the screen has h1, title, back link and sections in order', async () => {
    const user = userEvent.setup();
    await setup({ path: '/eu' });
    const links = within(screen.getByRole('main'))
      .getAllByRole('link')
      .map((l) => l.textContent);
    expect(links[links.indexOf(t('screens.household.home.title')) + 1]).toBe(
      t('screens.routine.row'),
    );
    await user.click(screen.getByRole('link', { name: t('screens.routine.row') }));
    await ready();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent(t('screens.routine.title'));
    await waitFor(() => {
      expect(h1).toHaveFocus();
    });
    expect(document.title).toBe(t('shell.pageTitle', { page: t('screens.routine.title') }));
    expect(
      within(screen.getByRole('main')).getByRole('link', {
        name: t('screens.household.home.back'),
      }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('navigation')).getByRole('link', { name: t('nav.me') }),
    ).toHaveAttribute('aria-current', 'page');
    const h2s = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(h2s).toEqual([
      t('screens.routine.week.title'),
      t('screens.routine.sick.title'),
      t('screens.routine.away.title'),
      t('screens.routine.events.title'),
      t('screens.routine.equipment.title'),
      t('screens.routine.rhythm.title'),
      t('screens.routine.cooking.title'),
      t('screens.routine.pattern.title'),
      t('screens.routine.novelty.title'),
    ]);
    expect(screen.getAllByText(t('screens.routine.shared'))).toHaveLength(8);
  });
});

describe('equipment (AC3, AC5)', () => {
  it('shows 9 checkboxes in EQUIPMENT order and sends setEquipment', async () => {
    const user = userEvent.setup();
    const { context } = await setup();
    await ready();
    const fieldset = screen.getByRole('group', { name: t('screens.routine.equipment.title') });
    const boxes = within(fieldset).getAllByRole('checkbox');
    expect(boxes.map((b) => b.closest('label')?.textContent)).toEqual([
      'Forno',
      'Micro-ondas',
      'Air fryer',
      'Bimby',
      'Panela de pressão',
      'Panela de cozedura lenta',
      'Liquidificadora',
      'Grelhador',
      'Congelador',
    ]);
    await user.click(chip('Forno'));
    expect(chip('Forno')).toBeChecked(); // before the response resolves
    await waitFor(() => {
      expect(context.householdOps).toHaveBeenCalledWith([
        { op: 'setEquipment', item: 'oven', enabled: true },
      ]);
    });
    expect(await screen.findByText(t('screens.routine.status.saved'))).toBeVisible();
  });

  it('unchecking Congelador with useFreezer sends both ops in one request', async () => {
    const ctx = fakeContext();
    ctx.state.context = {
      ...ctx.state.context,
      equipment: ['freezer'],
      rhythm: { ...ctx.state.context.rhythm, useFreezer: true },
    };
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    await user.click(chip('Congelador'));
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalledTimes(1);
    });
    const ops = ctx.householdOps.mock.calls[0]?.[0];
    expect(ops?.map((o) => o.op)).toEqual(['setRhythm', 'setEquipment']);
    expect(await screen.findByText(t('screens.routine.status.saved'))).toBeVisible();
    expect(ctx.state.context.rhythm.useFreezer).toBe(false);
  });

  it('serialises writes: one in flight at a time, in order', async () => {
    const ctx = fakeContext();
    const resolvers: (() => void)[] = [];
    const real = ctx.householdOps.getMockImplementation();
    if (!real) throw new Error('impl');
    let inflight = 0;
    let maxInflight = 0;
    ctx.householdOps.mockImplementation((ops) => {
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      return new Promise((resolve) => {
        resolvers.push(() => {
          inflight -= 1;
          resolve(real(ops));
        });
      });
    });
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    await user.click(chip('Forno'));
    await user.click(chip('Bimby'));
    expect(chip('Forno')).toBeChecked();
    expect(chip('Bimby')).toBeChecked();
    expect(screen.getByText(t('screens.routine.status.saving'))).toBeVisible();
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });
    await flush();
    expect(ctx.householdOps).toHaveBeenCalledTimes(1);
    act(() => resolvers[0]?.());
    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });
    act(() => resolvers[1]?.());
    expect(await screen.findByText(t('screens.routine.status.saved'))).toBeVisible();
    expect(maxInflight).toBe(1);
    expect(ctx.state.context.equipment).toEqual(['oven', 'bimby']);
  });
});

describe('usual attendance (AC4)', () => {
  it('lists the caller first with "(tu)", then the others; 7 days; no Marmita at dinner', async () => {
    await setup();
    await ready();
    const h3s = patternRegion()
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
    expect(h3s).toEqual(['Ana (tu)', 'Bruno']);
    expect(screen.getAllByText(t('weekdays.long.mon'))).toHaveLength(3);
    expect(screen.getAllByText(t('weekdays.long.sun'))).toHaveLength(3);
    const lunch = within(group('lunch', 'segunda', 'Ana')).getAllByRole('radio');
    expect(lunch.map((r) => r.closest('label')?.textContent)).toEqual(['Casa', 'Fora', 'Marmita']);
    const dinner = within(group('dinner', 'segunda', 'Ana')).getAllByRole('radio');
    expect(dinner.map((r) => r.closest('label')?.textContent)).toEqual(['Casa', 'Fora']);
    expect(group('lunch', 'segunda', 'Ana')).toHaveTextContent(t('screens.routine.meal.lunch'));
  });

  it('a one-member household shows one block', async () => {
    const ctx = fakeContext({ ...fakeContext().state.context });
    await setup({ context: ctx, view: { ...VIEW, members: [VIEW.members[1] as never] } });
    await ready();
    expect(patternRegion().getAllByRole('heading', { level: 3 })).toHaveLength(1);
  });

  it('fails closed: a pattern key with no member, or a member with no pattern, is not shown', async () => {
    const ctx = fakeContext(syntheticContext([MEMBER_A]));
    await setup({ context: ctx });
    await ready();
    expect(screen.queryByText('Bruno')).toBeNull();
    expect(patternRegion().getAllByRole('heading', { level: 3 })).toHaveLength(1);
  });

  it('changing a radio sends setPattern for that member, including the partner', async () => {
    const user = userEvent.setup();
    const { context } = await setup();
    await ready();
    await user.click(
      within(group('lunch', 'terça', 'Bruno')).getByRole('radio', { name: 'Marmita' }),
    );
    expect(
      within(group('lunch', 'terça', 'Bruno')).getByRole('radio', { name: 'Marmita' }),
    ).toBeChecked();
    await waitFor(() => {
      expect(context.householdOps).toHaveBeenCalledWith([
        { op: 'setPattern', memberId: MEMBER_B, weekday: 1, meal: 'lunch', value: 'lunchbox' },
      ]);
    });
    expect(await screen.findByText(t('screens.routine.status.saved'))).toBeVisible();
  });

  it('"Guardado." appears in the section that sent the op only', async () => {
    const user = userEvent.setup();
    await setup();
    await ready();
    await user.click(chip('Forno'));
    const saved = await screen.findByText(t('screens.routine.status.saved'));
    expect(saved.closest('section')).toBe(
      screen
        .getByRole('heading', { level: 2, name: t('screens.routine.equipment.title') })
        .closest('section'),
    );
    expect(screen.getAllByText(t('screens.routine.status.saved'))).toHaveLength(1);
  });
});

describe('write errors (AC6)', () => {
  it('400 CONTEXT_INVALID shows the mapped message and the control returns to the server value', async () => {
    const user = userEvent.setup();
    const ctx = failing({
      ok: false,
      error: { status: 400, code: 'CONTEXT_INVALID', issues: ['needsFreezer'] },
    });
    await setup({ context: ctx });
    await ready();
    await user.click(chip('Forno'));
    expect(await screen.findByText(t('screens.routine.errors.issue.needsFreezer'))).toBeVisible();
    expect(chip('Forno')).not.toBeChecked();
  });

  it('409 shows the conflict message and refetches', async () => {
    const user = userEvent.setup();
    const ctx = failing({ ok: false, error: { status: 409, code: 'CONTEXT_CONFLICT' } });
    await setup({ context: ctx });
    await ready();
    const before = ctx.household.mock.calls.length;
    await user.click(chip('Forno'));
    expect(await screen.findByText(t('screens.routine.errors.conflict'))).toBeVisible();
    await waitFor(() => {
      expect(ctx.household.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it.each([
    ['network', 'network' as const],
    ['5xx', { status: 500, code: undefined }],
    ['413', { status: 413, code: 'PAYLOAD_TOO_LARGE' }],
  ])('%s shows the generic message', async (_n, error) => {
    const user = userEvent.setup();
    await setup({ context: failing({ ok: false, error }) });
    await ready();
    await user.click(chip('Forno'));
    expect(await screen.findByText(t('screens.routine.errors.generic'))).toBeVisible();
  });

  it('401 invalidates `me`', async () => {
    const user = userEvent.setup();
    const { queryClient } = await setup({
      context: failing({ ok: false, error: { status: 401, code: undefined } }),
    });
    await ready();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await user.click(chip('Forno'));
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
    });
  });

  it('a failed write is not replaced by a later successful write\'s "Guardado."', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    const real = ctx.householdOps.getMockImplementation();
    if (!real) throw new Error('impl');
    const resolvers: (() => void)[] = [];
    let calls = 0;
    ctx.householdOps.mockImplementation((ops) => {
      calls += 1;
      const failIt = calls === 1;
      return new Promise((resolve) => {
        resolvers.push(() => {
          resolve(failIt ? { ok: false, error: { status: 500, code: undefined } } : real(ops));
        });
      });
    });
    await setup({ context: ctx });
    await ready();
    await user.click(chip('Forno'));
    await user.click(chip('Bimby'));
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });
    act(() => resolvers[0]?.());
    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });
    act(() => resolvers[1]?.());
    await flush();
    expect(await screen.findByText(t('screens.routine.errors.generic'))).toBeVisible();
    expect(screen.queryByText(t('screens.routine.status.saved'))).toBeNull();
  });

  it('after a network failure the context is fetched again', async () => {
    const user = userEvent.setup();
    const ctx = failing({ ok: false, error: 'network' });
    await setup({ context: ctx });
    await ready();
    const before = ctx.household.mock.calls.length;
    await user.click(chip('Forno'));
    await screen.findByText(t('screens.routine.errors.generic'));
    await waitFor(() => {
      expect(ctx.household.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it('a malformed 200 from the write also refetches', async () => {
    const user = userEvent.setup();
    const ctx = failing({ ok: false, error: { status: 200, code: undefined } });
    await setup({ context: ctx });
    await ready();
    const before = ctx.household.mock.calls.length;
    await user.click(chip('Forno'));
    await screen.findByText(t('screens.routine.errors.generic'));
    await waitFor(() => {
      expect(ctx.household.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it.each([
    ['unknown issue list', { status: 400, code: 'CONTEXT_INVALID', issues: [] }],
    ['no issue list', { status: 400, code: 'CONTEXT_INVALID' }],
  ])('400 with %s maps to the generic issue message', async (_n, error) => {
    const user = userEvent.setup();
    await setup({ context: failing({ ok: false, error }) });
    await ready();
    await user.click(chip('Forno'));
    expect(await screen.findByText(t('screens.routine.errors.issue.other'))).toBeVisible();
  });

  it('a local domain failure sends nothing and shows the mapped message', async () => {
    const user = userEvent.setup();
    const { context, queryClient } = await setup();
    await ready();
    const stored = queryClient.getQueryData<{
      context: ReturnType<typeof syntheticContext>;
      rev: number;
      weekStart: string;
    }>(contextKey);
    if (!stored) throw new Error('cache');
    act(() => {
      queryClient.setQueryData(contextKey, {
        rev: stored.rev,
        weekStart: stored.weekStart,
        context: {
          ...stored.context,
          equipment: [],
          rhythm: { ...stored.context.rhythm, useFreezer: true },
        },
      });
    });
    await user.click(chip('Forno'));
    expect(await screen.findByText(t('screens.routine.errors.issue.needsFreezer'))).toBeVisible();
    expect(context.householdOps).not.toHaveBeenCalled();
  });

  it('offline sends nothing and warns', async () => {
    const user = userEvent.setup();
    const { context } = await setup();
    await ready();
    onlineManager.setOnline(false);
    await user.click(chip('Forno'));
    expect(await screen.findByText(t('screens.routine.errors.offline'))).toBeVisible();
    expect(context.householdOps).not.toHaveBeenCalled();
    expect(chip('Forno')).not.toBeChecked();
  });
});

describe('write cache (AC5)', () => {
  it('a response replaces the cache; the refetch waits until nothing is pending', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    const real = ctx.householdOps.getMockImplementation();
    if (!real) throw new Error('impl');
    const resolvers: (() => void)[] = [];
    ctx.householdOps.mockImplementation(
      (ops) =>
        new Promise((resolve) => {
          resolvers.push(() => {
            resolve(real(ops));
          });
        }),
    );
    const { queryClient } = await setup({ context: ctx });
    await ready();
    const loads = ctx.household.mock.calls.length;
    await user.click(chip('Forno'));
    await user.click(chip('Bimby'));
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });
    act(() => resolvers[0]?.());
    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });
    expect(queryClient.getQueryData<{ rev: number }>(contextKey)?.rev).toBe(1);
    await flush();
    expect(ctx.household.mock.calls.length).toBe(loads);
    act(() => resolvers[1]?.());
    await waitFor(() => {
      expect(ctx.household.mock.calls.length).toBe(loads + 1);
    });
    expect(queryClient.getQueryData<{ rev: number }>(contextKey)?.rev).toBe(2);
  });
});

describe('load states (AC7)', () => {
  it('shows nothing, then the loading state after 300 ms', async () => {
    const ctx = fakeContext();
    ctx.household.mockImplementation(() => new Promise(() => undefined));
    await setup({ context: ctx });
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    expect(await screen.findByText(t('states.loading'))).toBeVisible();
  });

  it('a malformed context body shows ErrorState', async () => {
    const ctx = fakeContext();
    const api = createContextApi(() =>
      Promise.resolve(new Response(JSON.stringify({ context: {}, rev: 1 }), { status: 200 })),
    );
    ctx.household.mockImplementation(() => api.household());
    await setup({ context: ctx });
    expect(
      await screen.findByRole('button', { name: t('states.error.retry') }, { timeout: 4000 }),
    ).toBeVisible();
  });

  it('a failing household (names) load shows ErrorState', async () => {
    const householdApi = fakeHousehold({ ok: true }, () =>
      Promise.reject(new HouseholdLoadError(500)),
    );
    await setup({ householdApi });
    expect(
      await screen.findByRole('button', { name: t('states.error.retry') }, { timeout: 4000 }),
    ).toBeVisible();
  });

  it('401 on the names load invalidates `me`', async () => {
    const householdApi = fakeHousehold({ ok: true }, () =>
      Promise.reject(new HouseholdLoadError(401)),
    );
    const { queryClient } = await setup({ householdApi });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(
      () => {
        expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
      },
      { timeout: 4000 },
    );
  });

  it('a cached copy still renders offline, under the offline banner', async () => {
    await setup();
    await ready();
    act(() => {
      onlineManager.setOnline(false);
    });
    expect(await screen.findByText(t('states.offline'))).toBeVisible();
    expect(chip('Forno')).toBeVisible();
  });

  it('a cold start offline shows ErrorState and refetches on reconnect', async () => {
    const ctx = fakeContext();
    const good = ctx.household.getMockImplementation();
    if (!good) throw new Error('impl');
    ctx.household.mockRejectedValueOnce(new ContextLoadError(0));
    ctx.household.mockRejectedValueOnce(new ContextLoadError(0));
    await setup({ context: ctx, offline: true });
    expect(await screen.findByText(t('states.offline'))).toBeVisible();
    expect(
      await screen.findByRole('button', { name: t('states.error.retry') }, { timeout: 4000 }),
    ).toBeVisible();
    const before = ctx.household.mock.calls.length;
    act(() => {
      onlineManager.setOnline(true);
    });
    await ready();
    expect(ctx.household.mock.calls.length).toBeGreaterThan(before);
  });

  it('a failing context load shows ErrorState with retry', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    const good = ctx.household.getMockImplementation();
    ctx.household.mockRejectedValue(new ContextLoadError(500));
    const { queryClient } = await setup({ context: ctx });
    queryClient.setDefaultOptions({ queries: { retry: false } });
    const retry = await screen.findByRole(
      'button',
      { name: t('states.error.retry') },
      { timeout: 3000 },
    );
    if (good) ctx.household.mockImplementation(good);
    await user.click(retry);
    await ready();
  });

  it('401 on load invalidates `me`', async () => {
    const ctx = fakeContext();
    ctx.household.mockRejectedValue(new ContextLoadError(401));
    const { queryClient } = await setup({ context: ctx });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(
      () => {
        expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
      },
      { timeout: 4000 },
    );
  });
});

describe('privacy and cache (AC8)', () => {
  it('shared sections never write the private document; the cache holds only context, rev and weekStart', async () => {
    const ctx = fakeContext();
    const { queryClient } = await setup({ context: ctx });
    await ready();
    const cached = queryClient.getQueryData<Record<string, unknown>>(contextKey);
    expect(Object.keys(cached ?? {}).sort()).toEqual(['context', 'rev', 'weekStart']);
    // Shared sections never write the private document (029g reads it only in "Só para ti").
    expect(ctx.meOps).not.toHaveBeenCalled();
  });

  it('an identity change drops the shared context cache but keeps `me`', async () => {
    const { queryClient } = await setup();
    await ready();
    expect(queryClient.getQueryData(contextKey)).toBeDefined();
    const other = { ...FAKE_ME, userId: `${FAKE_ME.userId}-other` };
    act(() => {
      queryClient.setQueryData(meKey, other);
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(contextKey)).toBeUndefined();
    });
    expect(queryClient.getQueryData(meKey)).toEqual(other);
  });

  it('has no axe violations', async () => {
    await setup();
    await ready();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000); // a full-screen axe pass over every section; the 5s default is too tight
});

const lastOps = (ctx: ReturnType<typeof fakeContext>) =>
  ctx.householdOps.mock.calls[ctx.householdOps.mock.calls.length - 1]?.[0];

function withRhythm(
  patch: Partial<ReturnType<typeof syntheticContext>['rhythm']>,
  equipment: ReturnType<typeof syntheticContext>['equipment'] = [],
) {
  const ctx = fakeContext();
  ctx.state.context = {
    ...ctx.state.context,
    equipment,
    rhythm: { ...ctx.state.context.rhythm, ...patch },
  };
  return ctx;
}

describe('rhythm (029d AC1-AC5)', () => {
  it('has its own region and status, and 4 kind radios in order', async () => {
    await setup();
    await ready();
    const region = screen.getByRole('region', { name: t('screens.routine.rhythm.title') });
    const radios = within(region).getAllByRole('radio');
    expect(radios.map((r) => r.closest('label')?.textContent)).toEqual([
      'Cozinhar todas as refeiçõesCada refeição é feita no próprio dia.',
      'Cozinhar uma vez, comer duasO que se cozinha dá para duas refeições.',
      'Cozinhar a cada poucos diasCozinha-se de poucos em poucos dias e nos outros come-se o que ficou feito.',
      'Cozinhar em loteCozinha-se muito em 1 a 3 dias e o resto da semana vem do frigorífico ou do congelador.',
    ]);
    expect(
      screen.getByRole('radio', { name: t('screens.routine.rhythm.kind.everyMeal') }),
    ).toBeChecked();
    expect(within(region).getAllByRole('status').length).toBeGreaterThan(0);
  });

  it('rhythm and cooking regions each have their own status live region', async () => {
    await setup();
    await ready();
    for (const title of ['rhythm', 'cooking'] as const) {
      const region = screen.getByRole('region', { name: t(`screens.routine.${title}.title`) });
      expect(within(region).getAllByRole('status').length).toBeGreaterThan(0);
    }
  });

  it.each(
    RHYTHM_KINDS.map((kind, i) => ({
      kind,
      from: RHYTHM_KINDS[(i + 1) % RHYTHM_KINDS.length] ?? 'everyMeal',
    })),
  )('choosing %s sends one setRhythm with the whole rhythm', async ({ kind, from }) => {
    const ctx = withRhythm({ kind: from, batchDays: [0, 2] });
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    await user.click(screen.getByRole('radio', { name: t(`screens.routine.rhythm.kind.${kind}`) }));
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalledTimes(1);
    });
    expect(lastOps(ctx)).toEqual([
      { op: 'setRhythm', rhythm: { ...ctx.state.context.rhythm, kind, batchDays: [0, 2] } },
    ]);
  });

  it('re-choosing batch restores the kept days without a prefill', async () => {
    const ctx = withRhythm({ kind: 'batch', batchDays: [0, 2] });
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    await user.click(
      screen.getByRole('radio', { name: t('screens.routine.rhythm.kind.everyFewDays') }),
    );
    await waitFor(() => {
      expect(ctx.state.context.rhythm.kind).toBe('everyFewDays');
    });
    await user.click(screen.getByRole('radio', { name: t('screens.routine.rhythm.kind.batch') }));
    await waitFor(() => {
      expect(lastOps(ctx)).toEqual([
        {
          op: 'setRhythm',
          rhythm: { ...ctx.state.context.rhythm, kind: 'batch', batchDays: [0, 2] },
        },
      ]);
    });
    expect(ctx.state.context.rhythm.batchDays).toEqual([0, 2]);
  });

  it('choosing batch with no days sends [6]; leaving batch keeps the days', async () => {
    const ctx = withRhythm({ kind: 'everyMeal', batchDays: [] });
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    await user.click(screen.getByRole('radio', { name: t('screens.routine.rhythm.kind.batch') }));
    await waitFor(() => {
      expect(lastOps(ctx)).toEqual([
        { op: 'setRhythm', rhythm: { ...ctx.state.context.rhythm, kind: 'batch', batchDays: [6] } },
      ]);
    });
    expect(await screen.findByText(t('screens.routine.status.saved'))).toBeVisible();
    await user.click(
      screen.getByRole('radio', { name: t('screens.routine.rhythm.kind.everyFewDays') }),
    );
    await waitFor(() => {
      expect(ctx.state.context.rhythm).toMatchObject({ kind: 'everyFewDays', batchDays: [6] });
    });
    expect(screen.queryByRole('group', { name: t('screens.routine.rhythm.batchDays') })).toBeNull();
  });

  it('batch day chips: toggle, 4th disabled sends nothing, last day shows the message', async () => {
    const ctx = withRhythm({ kind: 'batch', batchDays: [0, 2, 4] });
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    const days = screen.getByRole('group', { name: t('screens.routine.rhythm.batchDays') });
    expect(within(days).getAllByRole('checkbox')).toHaveLength(7);
    const tue = within(days).getByRole('checkbox', { name: t('weekdays.long.tue') });
    expect(tue).toHaveAttribute('aria-disabled', 'true');
    await user.click(tue);
    await flush();
    expect(ctx.householdOps).not.toHaveBeenCalled();
    await user.click(within(days).getByRole('checkbox', { name: t('weekdays.long.mon') }));
    await waitFor(() => {
      expect(lastOps(ctx)).toEqual([
        { op: 'setRhythm', rhythm: { ...ctx.state.context.rhythm, batchDays: [2, 4] } },
      ]);
    });
    await user.click(within(days).getByRole('checkbox', { name: t('weekdays.long.wed') }));
    await waitFor(() => {
      expect(ctx.state.context.rhythm.batchDays).toEqual([4]);
    });
    const calls = ctx.householdOps.mock.calls.length;
    await user.click(within(days).getByRole('checkbox', { name: t('weekdays.long.fri') }));
    expect(await screen.findByText(t('screens.routine.errors.issue.emptyBatchDays'))).toBeVisible();
    expect(ctx.householdOps).toHaveBeenCalledTimes(calls);
  });

  it('fridge days select sends setRhythm', async () => {
    const ctx = fakeContext();
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    const select = screen.getByRole('combobox', { name: t('screens.routine.rhythm.fridgeDays') });
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['1 dia', '2 dias', '3 dias', '4 dias']);
    await user.selectOptions(select, '4');
    await waitFor(() => {
      expect(lastOps(ctx)).toEqual([
        { op: 'setRhythm', rhythm: { ...ctx.state.context.rhythm, fridgeDays: 4 } },
      ]);
    });
  });

  it('the freezer switch shows only with Congelador and hides at once when it is unchecked', async () => {
    const without = fakeContext();
    const user = userEvent.setup();
    await setup({ context: without });
    await ready();
    expect(rhythmRegion().queryByRole('switch')).toBeNull();
    expect(screen.getByText(t('screens.routine.rhythm.noFreezer'))).toBeVisible();
    cleanup();

    const ctx = withRhythm({ useFreezer: true }, ['freezer']);
    await setup({ context: ctx });
    await ready();
    expect(
      rhythmRegion().getByRole('switch', { name: t('screens.routine.rhythm.freezer') }),
    ).toBeChecked();
    await user.click(chip('Congelador'));
    expect(rhythmRegion().queryByRole('switch')).toBeNull();
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalledTimes(1);
    });
    expect(ctx.householdOps.mock.calls[0]?.[0].map((o) => o.op)).toEqual([
      'setRhythm',
      'setEquipment',
    ]);
  });

  it('the freezer switch sends useFreezer', async () => {
    const ctx = withRhythm({ useFreezer: false }, ['freezer']);
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    await user.click(
      rhythmRegion().getByRole('switch', { name: t('screens.routine.rhythm.freezer') }),
    );
    await waitFor(() => {
      expect(lastOps(ctx)).toEqual([
        { op: 'setRhythm', rhythm: { ...ctx.state.context.rhythm, useFreezer: true } },
      ]);
    });
  });

  it('a needsFreezer 400 shows its message in the rhythm section', async () => {
    const ctx = fakeContext();
    ctx.householdOps.mockImplementation(() =>
      Promise.resolve({
        ok: false,
        error: { status: 400, code: 'CONTEXT_INVALID', issues: ['needsFreezer'] },
      }),
    );
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    await user.selectOptions(
      screen.getByRole('combobox', { name: t('screens.routine.rhythm.fridgeDays') }),
      '3',
    );
    const region = screen.getByRole('region', { name: t('screens.routine.rhythm.title') });
    expect(
      await within(region).findByText(t('screens.routine.errors.issue.needsFreezer')),
    ).toBeVisible();
  });
});

describe('who cooks (029d AC6-AC9)', () => {
  const region = () => screen.getByRole('region', { name: t('screens.routine.cooking.title') });
  const mealGroup = (meal: 'lunch' | 'dinner', day: string) =>
    within(region()).getByRole('group', {
      name: t('screens.routine.cooking.group', {
        refeicao: t(`screens.routine.meal.${meal}`),
        dia: day,
      }),
    });

  it('lists 7 days with a lunch and a dinner group; cook options in order', async () => {
    await setup();
    await ready();
    expect(within(region()).getAllByRole('listitem')).toHaveLength(7);
    expect(mealGroup('dinner', 'domingo')).toBeVisible();
    const cook = within(mealGroup('lunch', 'segunda')).getByRole('combobox', {
      name: t('screens.routine.cooking.cook'),
    });
    expect(
      within(cook)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Qualquer um', 'Ana (tu)', 'Bruno']);
    expect(
      within(region()).getByText(t('screens.routine.cooking.quickHint', { n: 20 })),
    ).toBeVisible();
  });

  it('a one-member household has no cook select', async () => {
    const ctx = fakeContext(syntheticContext([MEMBER_A]));
    await setup({ context: ctx, view: { ...VIEW, members: VIEW.members.filter((m) => m.isSelf) } });
    await ready();
    expect(
      within(region()).queryByRole('combobox', { name: t('screens.routine.cooking.cook') }),
    ).toBeNull();
    expect(
      within(mealGroup('lunch', 'segunda')).getByRole('combobox', {
        name: t('screens.routine.cooking.minutes'),
      }),
    ).toBeVisible();
  });

  it('shows "Outra pessoa" for a stored cook outside the shown members', async () => {
    const ctx = fakeContext(syntheticContext([MEMBER_A, MEMBER_B, 'm-c']));
    const cooking = [...ctx.state.context.cooking] as unknown as Record<string, unknown>[];
    cooking[0] = { ...cooking[0], lunch: { cook: 'm-c', minutes: 25 } };
    ctx.state.context = {
      ...ctx.state.context,
      cooking: cooking as unknown as typeof ctx.state.context.cooking,
    };
    await setup({ context: ctx });
    await ready();
    const g = mealGroup('lunch', 'segunda');
    const cook = within(g).getByRole('combobox', { name: t('screens.routine.cooking.cook') });
    expect(cook).toHaveDisplayValue('Outra pessoa');
    const mins = within(g).getByRole('combobox', { name: t('screens.routine.cooking.minutes') });
    expect(
      within(mins)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      'Sem tempo para cozinhar',
      '10 min',
      '15 min',
      '20 min',
      '25 min',
      '30 min',
      '45 min',
      '1 h',
      '1 h 30 min',
      '2 h',
      '3 h',
      '4 h',
    ]);
  });

  it('changes send setCooking with the displayed other half and compose', async () => {
    const ctx = fakeContext();
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    const g = mealGroup('dinner', 'segunda');
    const shown = ctx.state.context.cooking[0].dinner.minutes;
    await user.selectOptions(
      within(g).getByRole('combobox', { name: t('screens.routine.cooking.cook') }),
      MEMBER_B,
    );
    await user.selectOptions(
      within(g).getByRole('combobox', { name: t('screens.routine.cooking.minutes') }),
      '90',
    );
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalledTimes(2);
    });
    expect(ctx.householdOps.mock.calls[0]?.[0]).toEqual([
      {
        op: 'setCooking',
        weekday: 0,
        meal: 'dinner',
        capacity: { cook: MEMBER_B, minutes: shown },
      },
    ]);
    expect(ctx.householdOps.mock.calls[1]?.[0]).toEqual([
      { op: 'setCooking', weekday: 0, meal: 'dinner', capacity: { cook: MEMBER_B, minutes: 90 } },
    ]);
    expect(
      within(g).getByRole('combobox', { name: t('screens.routine.cooking.minutes') }),
    ).toHaveDisplayValue('1 h 30 min');
  });

  it('"Guardado." shows in the cooking section only', async () => {
    const user = userEvent.setup();
    await setup();
    await ready();
    await user.selectOptions(
      within(mealGroup('lunch', 'terça')).getByRole('combobox', {
        name: t('screens.routine.cooking.minutes'),
      }),
      '45',
    );
    expect(await within(region()).findByText(t('screens.routine.status.saved'))).toBeVisible();
    expect(
      within(screen.getByRole('region', { name: t('screens.routine.rhythm.title') })).queryByText(
        t('screens.routine.status.saved'),
      ),
    ).toBeNull();
  });

  it('has no axe violations with batch days open', async () => {
    await setup({ context: withRhythm({ kind: 'batch', batchDays: [6] }) });
    await ready();
    const results = await axe.run(document.body, axeOpts);
    expect(results.violations).toEqual([]);
  });
});

describe('Fora do habitual (029e)', () => {
  const NOW = '2025-12-10T12:00:00Z'; // Wednesday; the fake server's week starts 2025-12-08
  const region = () => screen.getByRole('region', { name: t('screens.routine.week.title') });
  const wk = () => within(region());
  const mealGroup = (meal: 'lunch' | 'dinner', day: string, date: string, who: string) =>
    wk().getByRole('group', {
      name: t('screens.routine.week.group', {
        refeicao: t(`screens.routine.meal.${meal}`),
        dia: day,
        data: date,
        nome: who,
      }),
    });
  const dayHeads = () =>
    wk()
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
  const withNow = async (iso: string, opts?: Parameters<typeof setup>[0]) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(iso));
    const out = await setup(opts);
    await ready();
    return out;
  };
  afterEach(() => {
    vi.useRealTimers();
  });
  const lastWrite = (ctx: ReturnType<typeof fakeContext>) =>
    ctx.householdOps.mock.calls[ctx.householdOps.mock.calls.length - 1]?.[0];

  it('AC1/AC2: the section, the switch, the default week and the next week', async () => {
    const user = userEvent.setup();
    const context = fakeContext();
    await withNow(NOW, { context });
    expect(wk().getByText(t('screens.routine.week.hint'))).toBeVisible();
    expect(dayHeads()).toEqual([
      'Quarta-feira, 10 de dezembro',
      'Quinta-feira, 11 de dezembro',
      'Sexta-feira, 12 de dezembro',
      'Sábado, 13 de dezembro',
      'Domingo, 14 de dezembro',
    ]);
    const pick = wk().getByRole('group', { name: t('screens.routine.week.pick') });
    const thisBtn = within(pick).getByRole('button', { name: t('screens.routine.week.this') });
    expect(thisBtn).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(pick).getByRole('button', { name: t('screens.routine.week.next') }));
    expect(dayHeads()).toHaveLength(7);
    expect(dayHeads()[0]).toBe('Segunda-feira, 15 de dezembro');
    expect(thisBtn).toHaveAttribute('aria-pressed', 'false');
    expect(context.householdOps).not.toHaveBeenCalled();
  });

  it('AC2: a stale copy lists all 7 days', async () => {
    await withNow('2026-03-01T12:00:00Z');
    expect(dayHeads()).toHaveLength(7);
    expect(dayHeads()[0]).toBe('Segunda-feira, 8 de dezembro');
  });

  it('AC3: caller first, group names, no Marmita at dinner', async () => {
    await withNow(NOW);
    const names = wk()
      .getAllByText(/^(Ana \(tu\)|Bruno)$/)
      .map((n) => n.textContent);
    expect(names.slice(0, 2)).toEqual(['Ana (tu)', 'Bruno']);
    const lunch = mealGroup('lunch', 'quarta', '10 de dezembro', 'Ana');
    expect(
      within(lunch)
        .getAllByRole('radio')
        .map((r) => r.closest('label')?.textContent),
    ).toEqual(['Casa', 'Fora', 'Marmita']);
    const dinner = mealGroup('dinner', 'quarta', '10 de dezembro', 'Ana');
    expect(within(dinner).queryByRole('radio', { name: 'Marmita' })).toBeNull();
    expect(within(dinner).getByRole('radio', { name: 'Casa' })).toBeChecked();
  });

  it('AC4: a value sends it; the habitual value sends null; Repor resets and moves focus', async () => {
    const user = userEvent.setup();
    const context = fakeContext();
    await withNow(NOW, { context });
    const g = () => mealGroup('dinner', 'quarta', '10 de dezembro', 'Ana');
    await user.click(within(g()).getByRole('radio', { name: 'Fora' }));
    await waitFor(() => {
      expect(lastWrite(context)).toEqual([
        {
          op: 'setAttendance',
          memberId: MEMBER_A,
          from: '2025-12-10',
          meals: ['dinner'],
          value: 'out',
        },
      ]);
    });
    expect(await wk().findByText(t('screens.routine.week.source.override'))).toBeVisible();
    expect(g()).toHaveAccessibleDescription(t('screens.routine.week.source.override'));
    await user.click(within(g()).getByRole('radio', { name: 'Casa' }));
    await waitFor(() => {
      expect(lastWrite(context)).toEqual([
        {
          op: 'setAttendance',
          memberId: MEMBER_A,
          from: '2025-12-10',
          meals: ['dinner'],
          value: null,
        },
      ]);
    });
    await user.click(within(g()).getByRole('radio', { name: 'Fora' }));
    const reset = await wk().findByRole('button', {
      name: t('screens.routine.week.resetName', {
        grupo: t('screens.routine.week.group', {
          refeicao: 'Jantar',
          dia: 'quarta',
          data: '10 de dezembro',
          nome: 'Ana',
        }),
      }),
    });
    await user.click(reset);
    await waitFor(() => {
      expect(lastWrite(context)).toEqual([
        {
          op: 'setAttendance',
          memberId: MEMBER_A,
          from: '2025-12-10',
          meals: ['dinner'],
          value: null,
        },
      ]);
    });
    await waitFor(() => {
      expect(within(g()).getByRole('radio', { name: 'Casa' })).toHaveFocus();
    });
    expect(wk().queryByText(t('screens.routine.week.source.override'))).toBeNull();
  });

  it('AC4: event, away and holiday sources', async () => {
    const base = syntheticContext();
    const doc = {
      ...base,
      events: [
        {
          id: 'e1',
          label: 'Treino',
          anchor: '2025-12-10',
          every: 1,
          meal: 'dinner',
          members: [MEMBER_A],
          effect: 'out',
        },
      ],
      modes: [
        { id: 'a1', kind: 'away', from: '2025-12-12', to: '2025-12-12' },
        { id: 'h1', kind: 'holiday', from: '2025-12-13', to: '2025-12-13' },
      ],
    } as unknown as ReturnType<typeof syntheticContext>;
    await withNow(NOW, { context: fakeContext(doc) });
    expect(mealGroup('dinner', 'quarta', '10 de dezembro', 'Ana')).toHaveAccessibleDescription(
      'Evento que se repete: Treino',
    );
    expect(mealGroup('lunch', 'sexta', '12 de dezembro', 'Ana')).toHaveAccessibleDescription(
      t('screens.routine.week.source.away'),
    );
    expect(wk().queryAllByRole('button', { name: /^Repor/ })).toHaveLength(0);
    // A plain pattern cell has no source line and no description.
    const plain = mealGroup('dinner', 'quinta', '11 de dezembro', 'Ana');
    expect(plain).not.toHaveAttribute('aria-describedby');
  });

  it('AC4: holiday turns a pattern lunch box into home with its source line', async () => {
    const base = syntheticContext();
    const doc = {
      ...base,
      pattern: {
        ...base.pattern,
        [MEMBER_A]: (base.pattern[MEMBER_A] ?? []).map((d, i) =>
          i === 5 ? { ...d, lunch: 'lunchbox' } : d,
        ),
      },
      modes: [{ id: 'h1', kind: 'holiday', from: '2025-12-13', to: '2025-12-13' }],
    } as unknown as ReturnType<typeof syntheticContext>;
    await withNow(NOW, { context: fakeContext(doc) });
    expect(mealGroup('lunch', 'sábado', '13 de dezembro', 'Ana')).toHaveAccessibleDescription(
      t('screens.routine.week.source.holiday'),
    );
  });

  it('AC5: a recurring busy event does not turn Pouco tempo on', async () => {
    const doc = {
      ...syntheticContext(),
      events: [
        {
          id: 'e1',
          label: 'Reuniao',
          anchor: '2025-12-10',
          every: 1,
          meal: 'dinner',
          members: [MEMBER_A],
          effect: 'busy',
          minutes: 15,
        },
      ],
    } as unknown as ReturnType<typeof syntheticContext>;
    await withNow(NOW, { context: fakeContext(doc) });
    const sw = wk().getByRole('switch', { name: 'Pouco tempo, quarta, 10 de dezembro, Ana' });
    expect(sw).not.toBeChecked();
    expect(sw).toHaveAccessibleDescription(t('screens.routine.week.busyOff'));
  });

  it('AC5: Pouco tempo description per state, on sends 15, off sends null', async () => {
    const user = userEvent.setup();
    const context = fakeContext();
    await withNow(NOW, { context });
    const sw = () => wk().getByRole('switch', { name: 'Pouco tempo, quarta, 10 de dezembro, Ana' });
    expect(sw()).not.toBeChecked();
    // Browsers pad a positioned (sr-only) child with a space: the name is one text node instead.
    const nameId = sw().getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(nameId)?.childNodes).toHaveLength(1);
    expect(sw()).toHaveAccessibleDescription(t('screens.routine.week.busyOff'));
    await user.click(sw());
    await waitFor(() => {
      expect(lastWrite(context)).toEqual([
        { op: 'setBusy', memberId: MEMBER_A, date: '2025-12-10', minutes: 15 },
      ]);
    });
    expect(sw()).toBeChecked();
    expect(sw()).toHaveAccessibleDescription(t('screens.routine.week.busyUpTo', { n: '15' }));
    await user.click(sw());
    await waitFor(() => {
      expect(lastWrite(context)).toEqual([
        { op: 'setBusy', memberId: MEMBER_A, date: '2025-12-10', minutes: null },
      ]);
    });
  });

  it('AC5: a 0-minute entry shows on with its description', async () => {
    const doc = {
      ...syntheticContext(),
      busy: [{ memberId: MEMBER_B, date: '2025-12-11', minutes: 0 }],
    };
    await withNow(NOW, { context: fakeContext(doc) });
    const sw = wk().getByRole('switch', { name: 'Pouco tempo, quinta, 11 de dezembro, Bruno' });
    expect(sw).toBeChecked();
    expect(sw).toHaveAccessibleDescription(t('screens.routine.week.busyNone'));
  });

  it('AC6: shows the value at once, "Guardado." only here, and maps a 400', async () => {
    const user = userEvent.setup();
    await withNow(NOW);
    const g = mealGroup('lunch', 'quinta', '11 de dezembro', 'Bruno');
    await user.click(within(g).getByRole('radio', { name: 'Marmita' }));
    expect(within(g).getByRole('radio', { name: 'Marmita' })).toBeChecked();
    await within(region()).findByText(t('screens.routine.status.saved'));
    expect(screen.getAllByText(t('screens.routine.status.saved'))).toHaveLength(1);
  });

  it('AC6: a 400 shows the mapped message, never server text', async () => {
    const user = userEvent.setup();
    const ctx = failing({
      ok: false,
      error: { status: 400, code: 'CONTEXT_INVALID', issues: [] },
    });
    await withNow(NOW, { context: ctx });
    await user.click(
      within(mealGroup('lunch', 'quinta', '11 de dezembro', 'Bruno')).getByRole('radio', {
        name: 'Fora',
      }),
    );
    expect(await wk().findByText(t('screens.routine.errors.issue.other'))).toBeVisible();
  });

  it('privacy: no private write; the week.own marker is nowhere', async () => {
    const ctx = fakeContext();
    const { queryClient } = await withNow(NOW, { context: ctx });
    // Shared sections never write the private document (029g reads it only in "Só para ti").
    expect(ctx.meOps).not.toHaveBeenCalled();
    expect(JSON.stringify(queryClient.getQueryData(contextKey))).not.toContain(OWN_MARKER);
    expect(document.body.innerHTML).not.toContain(OWN_MARKER);
  });

  it('has no axe violations with the new section', async () => {
    await withNow(NOW);
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });
});

describe('Férias e ausências (029f)', () => {
  const NOW = '2025-12-10T12:00:00Z';
  const away = () => within(screen.getByRole('region', { name: t('screens.routine.away.title') }));
  const withNow = async (opts?: Parameters<typeof setup>[0]) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    const out = await setup(opts);
    await ready();
    return out;
  };
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const docWith = (modes: unknown[]) =>
    ({ ...syntheticContext(), modes }) as unknown as ReturnType<typeof syntheticContext>;
  const lastWrite = (ctx: ReturnType<typeof fakeContext>) =>
    ctx.householdOps.mock.calls[ctx.householdOps.mock.calls.length - 1]?.[0];
  const openForm = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(away().getByRole('button', { name: t('screens.routine.away.add') }));
  };
  const setDate = (label: string, value: string) => {
    fireEvent.change(away().getByLabelText(label), { target: { value } });
  };
  const FIRST = () => t('screens.routine.away.first');
  const LAST = () => t('screens.routine.away.last');

  it('AC2: lists only upcoming modes, sorted, with the period and year rules; empty text', async () => {
    await withNow({
      context: fakeContext(
        docWith([
          { id: 'z', kind: 'away', from: '2025-12-20', to: '2025-12-20' },
          { id: 'old', kind: 'holiday', from: '2025-12-01', to: '2025-12-09' },
          { id: 'b', kind: 'holiday', from: '2025-12-23', to: '2025-12-28' },
          { id: 'c', kind: 'holiday', from: '2025-12-30', to: '2026-01-03' },
        ]),
      ),
    });
    const items = away().getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'Ausência, 20 de dezembro' + 'Remover',
      'Férias, De 23 de dezembro a 28 de dezembro' + 'Remover',
      'Férias, De 30 de dezembro de 2025 a 3 de janeiro de 2026' + 'Remover',
    ]);
    expect(items[0]?.querySelector('strong')?.textContent).toBe('Ausência');
  });

  it('AC2: empty state', async () => {
    await withNow();
    expect(away().getByText(t('screens.routine.away.empty'))).toBeVisible();
    expect(away().queryByRole('list')).toBeNull();
  });

  it('AC3: remove at once, undo text and focus, undo re-puts the same mode', async () => {
    const user = userEvent.setup();
    const mode = { id: 'm1', kind: 'away', from: '2025-12-20', to: '2025-12-22' };
    const ctx = fakeContext(docWith([mode]));
    await withNow({ context: ctx });
    const entry = 'Ausência, De 20 de dezembro a 22 de dezembro';
    await user.click(
      away().getByRole('button', { name: t('screens.routine.removeName', { entrada: entry }) }),
    );
    expect(lastWrite(ctx)).toEqual([{ op: 'removeMode', id: 'm1' }]);
    const undo = await away().findByRole('button', { name: t('screens.routine.undo') });
    expect(away().getByText(t('screens.routine.removed', { entrada: entry }))).toBeVisible();
    expect(away().queryByRole('list')).toBeNull();
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    await user.click(undo);
    await waitFor(() => {
      expect(lastWrite(ctx)).toEqual([{ op: 'putMode', mode }]);
    });
    const back = await away().findByRole('button', {
      name: t('screens.routine.removeName', { entrada: entry }),
    });
    await waitFor(() => {
      expect(back).toHaveFocus();
    });
    expect(away().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
  });

  it('AC3: the item leaves before the response; a failed remove has no undo and the item returns', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(
      docWith([{ id: 'm1', kind: 'holiday', from: '2025-12-20', to: '2025-12-20' }]),
    );
    let release: (r: OpsResult) => void = () => undefined;
    ctx.householdOps.mockImplementationOnce(
      () =>
        new Promise<OpsResult>((r) => {
          release = r;
        }),
    );
    await withNow({ context: ctx });
    await user.click(away().getByRole('button', { name: /^Remover/ }));
    expect(away().queryByRole('listitem')).toBeNull();
    release({ ok: false, error: { status: 500, code: 'X' } as never });
    expect(await away().findByText(t('screens.routine.errors.generic'))).toBeVisible();
    expect(away().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
    await waitFor(() => {
      expect(away().getAllByRole('listitem')).toHaveLength(1);
    });
  });

  it('AC3: the next write clears the undo', async () => {
    const user = userEvent.setup();
    await withNow({
      context: fakeContext(
        docWith([{ id: 'm1', kind: 'holiday', from: '2025-12-20', to: '2025-12-20' }]),
      ),
    });
    await user.click(away().getByRole('button', { name: /^Remover/ }));
    await away().findByRole('button', { name: t('screens.routine.undo') });
    await openForm(user);
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    await away().findByText(t('screens.routine.status.saved'));
    expect(away().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
  });

  it('AC4: defaults and "Último dia" follows "Primeiro dia"', async () => {
    const user = userEvent.setup();
    await withNow();
    const trigger = away().getByRole('button', { name: t('screens.routine.away.add') });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await openForm(user);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(away().getByRole('form', { name: t('screens.routine.away.add') })).toBeVisible();
    expect(away().getByRole('radio', { name: 'Férias' })).toBeChecked();
    expect(away().getByLabelText(FIRST())).toHaveValue('2025-12-10');
    expect(away().getByLabelText(LAST())).toHaveValue('2025-12-10');
    expect(away().getByLabelText(LAST())).toHaveAccessibleDescription(
      t('screens.routine.away.lastHint'),
    );
    expect(
      away().getByRole('group', { name: t('screens.routine.away.kindLegend') }),
    ).toHaveAccessibleDescription(t('screens.routine.away.kindHint'));
    setDate(FIRST(), '2025-12-20');
    expect(away().getByLabelText(LAST())).toHaveValue('2025-12-20');
    expect(away().getByLabelText(LAST())).toHaveAttribute('min', '2025-12-20');
  });

  it('AC4: Cancelar closes, clears and focuses the trigger', async () => {
    const user = userEvent.setup();
    await withNow();
    await openForm(user);
    await user.click(away().getByRole('radio', { name: 'Ausência' }));
    await user.click(away().getByRole('button', { name: t('screens.routine.away.cancel') }));
    expect(away().queryByRole('form')).toBeNull();
    await waitFor(() => {
      expect(away().getByRole('button', { name: t('screens.routine.away.add') })).toHaveFocus();
    });
    await openForm(user);
    expect(away().getByRole('radio', { name: 'Férias' })).toBeChecked();
  });

  it('AC5: an empty date, a long range and the 21st mode', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await withNow({ context: ctx });
    await openForm(user);
    const submit = () =>
      user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    setDate(FIRST(), '');
    await submit();
    expect(away().getByText(t('screens.routine.away.dateMissing'))).toBeVisible();
    expect(away().getByLabelText(FIRST())).toHaveAttribute('aria-invalid', 'true');
    expect(away().getByLabelText(FIRST())).toHaveFocus();
    expect(ctx.householdOps).not.toHaveBeenCalled();
    setDate(FIRST(), '2025-12-20');
    setDate(LAST(), '2026-03-01');
    await submit();
    expect(away().getByText(t('screens.routine.errors.issue.rangeTooLong'))).toBeVisible();
    expect(away().getByLabelText(LAST())).toHaveFocus();
    expect(away().getByLabelText(LAST())).toHaveValue('2026-03-01');
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('AC5: tooMany lands in the section', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `m${String(i).padStart(2, '0')}`,
      kind: 'away',
      from: '2026-01-01',
      to: '2026-01-01',
    }));
    const ctx = fakeContext(docWith(many));
    await withNow({ context: ctx });
    await openForm(user);
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    const msg = await away().findByText(t('screens.routine.errors.issue.tooMany'));
    expect(msg).toBeVisible();
    const alert = msg.closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.closest('form')).toBeNull();
    expect(alert?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('AC6: create sends only id, kind, from, to; closes, resets and focuses; same id on retry', async () => {
    const user = userEvent.setup();
    let minted = 0;
    vi.stubGlobal('crypto', { randomUUID: () => `id-minted-${String(++minted)}` });
    const ctx = fakeContext();
    ctx.householdOps.mockImplementationOnce(() =>
      Promise.resolve({ ok: false, error: 'network' } as OpsResult),
    );
    await withNow({ context: ctx });
    await openForm(user);
    await user.click(away().getByRole('radio', { name: 'Ausência' }));
    setDate(FIRST(), '2025-12-20');
    setDate(LAST(), '2025-12-22');
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    expect(await away().findByText(t('screens.routine.errors.generic'))).toBeVisible();
    expect(away().getByLabelText(LAST())).toHaveValue('2025-12-22');
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    await away().findByText(t('screens.routine.status.saved'));
    const expected = {
      op: 'putMode',
      mode: { id: 'id-minted-1', kind: 'away', from: '2025-12-20', to: '2025-12-22' },
    };
    expect(ctx.householdOps.mock.calls.map((c) => c[0])).toEqual([[expected], [expected]]);
    expect(minted).toBe(1);
    expect(ctx.state.context.modes).toHaveLength(1);
    expect(away().queryByRole('form')).toBeNull();
    await waitFor(() => {
      expect(away().getByRole('button', { name: t('screens.routine.away.add') })).toHaveFocus();
    });
    expect(away().getAllByRole('listitem')).toHaveLength(1);
  });

  it('AC6: Adicionar is aria-disabled while a write is in flight and sends nothing', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    ctx.householdOps.mockImplementation(() => new Promise<OpsResult>(() => undefined));
    await withNow({ context: ctx });
    await openForm(user);
    const submit = away().getByRole('button', { name: t('screens.routine.away.submit') });
    await user.click(submit);
    await waitFor(() => {
      expect(submit).toHaveAttribute('aria-disabled', 'true');
    });
    expect(away().getAllByRole('listitem')).toHaveLength(1);
    await user.click(submit);
    expect(ctx.householdOps).toHaveBeenCalledTimes(1);
  });

  it('AC6: offline keeps the form and its values', async () => {
    const user = userEvent.setup();
    await withNow({ offline: true });
    await openForm(user);
    setDate(FIRST(), '2025-12-20');
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    expect(await away().findByText(t('screens.routine.errors.offline'))).toBeVisible();
    expect(away().getByLabelText(FIRST())).toHaveValue('2025-12-20');
  });

  it('AC7: an absence over a shown date shows its source line in Fora do habitual', async () => {
    const user = userEvent.setup();
    await withNow();
    await openForm(user);
    await user.click(away().getByRole('radio', { name: 'Ausência' }));
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    await waitFor(() => {
      expect(
        within(screen.getByRole('region', { name: t('screens.routine.week.title') })).getAllByText(
          t('screens.routine.week.source.away'),
        ).length,
      ).toBeGreaterThan(0);
    });
  });

  it('AC1: hint, shared line and its own live regions', async () => {
    await withNow();
    const region = screen.getByRole('region', { name: t('screens.routine.away.title') });
    expect(away().getByText(t('screens.routine.away.hint'))).toBeVisible();
    expect(away().getByText(t('screens.routine.shared'))).toBeVisible();
    expect(region.querySelector('svg')).not.toBeNull();
    expect(away().getByRole('status')).toBeInTheDocument();
    expect(away().getByRole('alert')).toBeInTheDocument();
  });

  it('AC5: a last day before the first day shows rangeOrder under "Último dia" and sends nothing', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await withNow({ context: ctx });
    await openForm(user);
    setDate(FIRST(), '2025-12-20');
    setDate(LAST(), '2025-12-18');
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    expect(away().getByText(t('screens.routine.errors.issue.rangeOrder'))).toBeVisible();
    expect(away().getByLabelText(LAST())).toHaveAttribute('aria-invalid', 'true');
    expect(away().getByLabelText(LAST())).toHaveFocus();
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('AC3: a failed undo shows the generic message and no undo', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(
      docWith([{ id: 'm1', kind: 'holiday', from: '2025-12-20', to: '2025-12-20' }]),
    );
    await withNow({ context: ctx });
    await user.click(away().getByRole('button', { name: /^Remover/ }));
    const undo = await away().findByRole('button', { name: t('screens.routine.undo') });
    ctx.householdOps.mockImplementationOnce(() =>
      Promise.resolve({ ok: false, error: 'network' } as OpsResult),
    );
    await user.click(undo);
    expect(await away().findByText(t('screens.routine.errors.generic'))).toBeVisible();
    expect(away().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
  });

  it('AC8: a 409 on remove and on add shows the conflict message', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(
      docWith([{ id: 'm1', kind: 'holiday', from: '2025-12-20', to: '2025-12-20' }]),
    );
    const conflict = () =>
      Promise.resolve({
        ok: false,
        error: { status: 409, code: 'CONTEXT_CONFLICT' },
      } as unknown as OpsResult);
    ctx.householdOps.mockImplementationOnce(conflict);
    await withNow({ context: ctx });
    await user.click(away().getByRole('button', { name: /^Remover/ }));
    expect(await away().findByText(t('screens.routine.errors.conflict'))).toBeVisible();
    expect(away().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
    ctx.householdOps.mockImplementationOnce(conflict);
    await openForm(user);
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    expect(await away().findByText(t('screens.routine.errors.conflict'))).toBeVisible();
    expect(away().getByRole('form')).toBeVisible();
  });

  it('AC6: Remover is ignored while an add is in flight, so the add still closes the form', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(
      docWith([{ id: 'm1', kind: 'holiday', from: '2025-12-20', to: '2025-12-20' }]),
    );
    let release: (r: OpsResult) => void = () => undefined;
    const real = ctx.householdOps.getMockImplementation();
    ctx.householdOps.mockImplementationOnce(
      (ops) =>
        new Promise<OpsResult>((r) => {
          release = r;
          void real?.(ops);
        }),
    );
    await withNow({ context: ctx });
    await openForm(user);
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    const remove = (await away().findAllByRole('button', { name: /^Remover/ })).at(1);
    if (!remove) throw new Error('expected two Remover buttons');
    await waitFor(() => {
      expect(remove).toHaveAttribute('aria-disabled', 'true');
    });
    await user.click(remove);
    expect(ctx.householdOps).toHaveBeenCalledTimes(1);
    release({ ok: true, context: ctx.state.context, rev: ctx.state.rev });
    await waitFor(() => {
      expect(away().queryByRole('form')).toBeNull();
    });
    await waitFor(() => {
      expect(away().getByRole('button', { name: t('screens.routine.away.add') })).toHaveFocus();
    });
  });

  it('privacy: no private write and no extra keys in the body', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const ctx = fakeContext();
    await withNow({ context: ctx });
    await openForm(user);
    await user.click(away().getByRole('button', { name: t('screens.routine.away.submit') }));
    await away().findByText(t('screens.routine.status.saved'));
    const op = ctx.householdOps.mock.calls[0]?.[0][0] as { mode: object };
    expect(Object.keys(op.mode).sort()).toEqual(['from', 'id', 'kind', 'to']);
    expect(document.body.innerHTML).not.toContain(OWN_MARKER);
    expect(fetchSpy).not.toHaveBeenCalled();
    // Shared sections never write the private document (029g reads it only in "Só para ti").
    expect(ctx.meOps).not.toHaveBeenCalled();
  });

  it('has no axe violations with the form open and closed', async () => {
    const user = userEvent.setup();
    await withNow({
      context: fakeContext(
        docWith([{ id: 'm1', kind: 'holiday', from: '2025-12-20', to: '2025-12-21' }]),
      ),
    });
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    await openForm(user);
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000); // two full-screen axe passes; the 5s default is too tight under coverage
});

describe('Eventos que se repetem (029h)', () => {
  const NOW = '2025-12-10T12:00:00Z'; // Wednesday
  const ev = () => within(screen.getByRole('region', { name: t('screens.routine.events.title') }));
  const withNow = async (opts?: Parameters<typeof setup>[0]) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
    const out = await setup(opts);
    await ready();
    return out;
  };
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const docWith = (events: unknown[]) =>
    ({ ...syntheticContext(), events }) as unknown as ReturnType<typeof syntheticContext>;
  const lastWrite = (ctx: ReturnType<typeof fakeContext>) =>
    ctx.householdOps.mock.calls[ctx.householdOps.mock.calls.length - 1]?.[0];
  const weekly = {
    id: 'e1',
    label: 'Jantar de equipa',
    anchor: '2025-12-05', // Friday
    every: 1,
    meal: 'dinner',
    members: [MEMBER_A, MEMBER_B],
    effect: 'out',
  };
  const ADD = () => t('screens.routine.events.add');
  const openForm = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(ev().getByRole('button', { name: ADD() }));
  };

  it('sits after Férias e ausências and lists upcoming events with their details', async () => {
    await withNow({
      context: fakeContext(
        docWith([
          { ...weekly, id: 'old', label: 'Antigo', until: '2025-12-09' },
          {
            ...weekly,
            id: 'e2',
            label: 'Treino',
            anchor: '2025-12-08',
            every: 2,
            meal: 'lunch',
            members: [MEMBER_A],
            effect: 'busy',
            minutes: 15,
            until: '2026-02-02',
          },
          weekly,
        ]),
      ),
    });
    const h2 = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(h2.indexOf(t('screens.routine.events.title'))).toBe(
      h2.indexOf(t('screens.routine.away.title')) + 1,
    );
    const items = ev().getAllByRole('listitem');
    expect(items).toHaveLength(2);
    // Friday 12 Dec comes before Monday 22 Dec (every 2 weeks from the 8th)
    expect(items[0]?.textContent).toContain('Jantar de equipa');
    expect(items[0]?.textContent).toContain('Sexta-feira, todas as semanas');
    expect(items[0]?.textContent).toContain('Jantar · Ana e Bruno · Refeição fora de casa');
    expect(items[0]?.textContent).toContain('Próxima vez: 12 de dezembro');
    expect(items[1]?.textContent).toContain('Segunda-feira, de 2 em 2 semanas');
    expect(items[1]?.textContent).toContain(
      'Almoço · Bruno · Pouco tempo: até 15 min'.replace('Bruno', 'Ana'),
    );
    expect(items[1]?.textContent).toContain('Até 2 de fevereiro de 2026');
  });

  it('empty state', async () => {
    await withNow();
    expect(ev().getByText(t('screens.routine.events.empty'))).toBeVisible();
  });

  it('remove sends removeEvent, undo re-puts the same event', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(docWith([weekly]));
    await withNow({ context: ctx });
    const entry = 'Jantar de equipa, Sexta-feira, todas as semanas';
    await user.click(
      ev().getByRole('button', { name: t('screens.routine.removeName', { entrada: entry }) }),
    );
    expect(lastWrite(ctx)).toEqual([{ op: 'removeEvent', id: 'e1' }]);
    const undo = await ev().findByRole('button', { name: t('screens.routine.undo') });
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    expect(ev().queryByRole('list')).toBeNull();
    await user.click(undo);
    await waitFor(() => {
      expect(lastWrite(ctx)).toEqual([{ op: 'putEvent', event: weekly }]);
    });
    const back = await ev().findByRole('button', {
      name: t('screens.routine.removeName', { entrada: entry }),
    });
    await waitFor(() => {
      expect(back).toHaveFocus();
    });
  });

  it('create: defaults, sends the event with a client-minted id, closes and focuses', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('crypto', { randomUUID: () => 'id-ev-1' });
    const ctx = fakeContext();
    await withNow({ context: ctx });
    await openForm(user);
    expect(ev().getByRole('radio', { name: 'Todas as semanas' })).toBeChecked();
    expect(ev().getByRole('radio', { name: 'Jantar' })).toBeChecked();
    expect(ev().getByRole('checkbox', { name: 'Ana (tu)' })).toBeChecked();
    expect(ev().getByRole('checkbox', { name: 'Bruno' })).not.toBeChecked();
    expect(ev().getByRole('radio', { name: 'Refeição fora de casa' })).toBeChecked();
    expect(ev().queryByLabelText(t('screens.routine.events.minutes'))).toBeNull();
    await user.type(ev().getByLabelText(t('screens.routine.events.name')), '  Jantar fora ');
    await user.click(ev().getByRole('checkbox', { name: 'Bruno' }));
    await user.click(ev().getByRole('radio', { name: 'De 2 em 2 semanas' }));
    await user.click(ev().getByRole('radio', { name: 'Pouco tempo para cozinhar' }));
    expect(ev().getByLabelText(t('screens.routine.events.minutes'))).toHaveValue('15');
    await user.click(ev().getByRole('button', { name: t('screens.routine.events.submit') }));
    await ev().findByText(t('screens.routine.status.saved'));
    expect(lastWrite(ctx)).toEqual([
      {
        op: 'putEvent',
        event: {
          id: 'id-ev-1',
          label: 'Jantar fora',
          anchor: '2025-12-10',
          every: 2,
          meal: 'dinner',
          members: [MEMBER_A, MEMBER_B],
          effect: 'busy',
          minutes: 15,
        },
      },
    ]);
    expect(ev().queryByRole('form')).toBeNull();
    await waitFor(() => {
      expect(ev().getByRole('button', { name: ADD() })).toHaveFocus();
    });
    expect(ev().getAllByRole('listitem')).toHaveLength(1);
  });

  it('validation: a blank name and nobody selected show inline and send nothing', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await withNow({ context: ctx });
    await openForm(user);
    await user.click(ev().getByRole('checkbox', { name: 'Ana (tu)' }));
    await user.click(ev().getByRole('button', { name: t('screens.routine.events.submit') }));
    expect(ctx.householdOps).not.toHaveBeenCalled();
    expect(await ev().findByText(t('screens.routine.errors.issue.blank'))).toBeVisible();
    expect(ev().getByText(t('screens.routine.events.membersMissing'))).toBeVisible();
    expect(ev().getByLabelText(t('screens.routine.events.name'))).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await waitFor(() => {
      expect(ev().getByLabelText(t('screens.routine.events.name'))).toHaveFocus();
    });
  });

  it('validation: symbols in the name show the plain-text message', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await withNow({ context: ctx });
    await openForm(user);
    fireEvent.change(ev().getByLabelText(t('screens.routine.events.name')), {
      target: { value: 'a‮b' },
    });
    await user.click(ev().getByRole('button', { name: t('screens.routine.events.submit') }));
    expect(await ev().findByText(t('screens.routine.events.badLabel'))).toBeVisible();
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('Cancelar closes the form and keeps the trigger focused', async () => {
    const user = userEvent.setup();
    await withNow();
    await openForm(user);
    await user.click(ev().getByRole('button', { name: t('screens.routine.events.cancel') }));
    expect(ev().queryByRole('form')).toBeNull();
    await waitFor(() => {
      expect(ev().getByRole('button', { name: ADD() })).toHaveFocus();
    });
  });

  it('a one-member household hides "Quem" and sends that member', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(syntheticContext([MEMBER_A]));
    await withNow({
      context: ctx,
      view: { ...VIEW, members: VIEW.members.filter((m) => m.id === MEMBER_A) },
    });
    await openForm(user);
    expect(ev().queryByRole('group', { name: t('screens.routine.events.whoLegend') })).toBeNull();
    await user.type(ev().getByLabelText(t('screens.routine.events.name')), 'Treino');
    await user.click(ev().getByRole('button', { name: t('screens.routine.events.submit') }));
    await ev().findByText(t('screens.routine.status.saved'));
    const op = lastWrite(ctx)?.[0] as unknown as { event: { members: string[] } };
    expect(op.event.members).toEqual([MEMBER_A]);
  });

  it('a busy event shows its line under "Pouco tempo" in Fora do habitual, for its members only', async () => {
    await withNow({
      context: fakeContext(
        docWith([
          {
            ...weekly,
            id: 'b1',
            label: 'Treino',
            effect: 'busy',
            minutes: 10,
            meal: 'lunch',
            members: [MEMBER_A],
          },
        ]),
      ),
    });
    const week = within(screen.getByRole('region', { name: t('screens.routine.week.title') }));
    const lines = week.getAllByText(/Evento que se repete: Treino \(almoço, até 10 min\)\./);
    // Friday 12 Dec and Friday 19 Dec are not both in "this week": one line, Ana only
    expect(lines).toHaveLength(1);
    const cell = lines[0]?.parentElement;
    expect(cell?.textContent).toContain('Ana');
    expect(cell?.textContent).not.toContain('Bruno');
    expect(week.getAllByText('Bruno')).not.toHaveLength(0);
    for (const p of week.getAllByText('Bruno')) {
      expect(p.parentElement?.textContent).not.toContain('Evento que se repete');
    }
  });

  const submitBtn = () => ev().getByRole('button', { name: t('screens.routine.events.submit') });
  const typeName = async (user: ReturnType<typeof userEvent.setup>, v = 'Treino') => {
    await user.type(ev().getByLabelText(t('screens.routine.events.name')), v);
  };
  const REMOVE = /^Remover/;

  it('AC5: the 31st event shows tooMany in the section and sends nothing', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...weekly,
      id: `e${String(i).padStart(2, '0')}`,
    }));
    const ctx = fakeContext(docWith(many));
    await withNow({ context: ctx });
    await openForm(user);
    await typeName(user);
    await user.click(submitBtn());
    const msg = await ev().findByText(t('screens.routine.errors.issue.tooMany'));
    expect(msg.closest('form')).toBeNull();
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('AC6: a failed create keeps the form and its values and retries with the same id', async () => {
    const user = userEvent.setup();
    let minted = 0;
    vi.stubGlobal('crypto', { randomUUID: () => `id-ev-${String(++minted)}` });
    const ctx = fakeContext();
    ctx.householdOps.mockImplementationOnce(() =>
      Promise.resolve({ ok: false, error: 'network' } as OpsResult),
    );
    await withNow({ context: ctx });
    await openForm(user);
    await typeName(user, 'Jantar fora');
    await user.click(submitBtn());
    expect(await ev().findByText(t('screens.routine.errors.generic'))).toBeVisible();
    expect(ev().getByLabelText(t('screens.routine.events.name'))).toHaveValue('Jantar fora');
    await user.click(submitBtn());
    await ev().findByText(t('screens.routine.status.saved'));
    const ops = ctx.householdOps.mock.calls.map((c) => c[0]);
    expect(ops).toHaveLength(2);
    expect(ops[0]).toEqual(ops[1]);
    expect(minted).toBe(1);
    expect(ctx.state.context.events).toHaveLength(1);
  });

  it('AC6: offline keeps the form and its values', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await withNow({ context: ctx, offline: true });
    await openForm(user);
    await typeName(user, 'Treino');
    await user.click(submitBtn());
    expect(await ev().findByText(t('screens.routine.errors.offline'))).toBeVisible();
    expect(ev().getByLabelText(t('screens.routine.events.name'))).toHaveValue('Treino');
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('AC6: Adicionar is aria-disabled while a write is in flight and sends nothing', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    ctx.householdOps.mockImplementation(() => new Promise<OpsResult>(() => undefined));
    await withNow({ context: ctx });
    await openForm(user);
    await typeName(user);
    const submit = submitBtn();
    await user.click(submit);
    await waitFor(() => {
      expect(submit).toHaveAttribute('aria-disabled', 'true');
    });
    await user.click(submit);
    expect(ctx.householdOps).toHaveBeenCalledTimes(1);
  });

  it('AC3: the item leaves before the response; a failed remove has no undo and the item returns', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(docWith([weekly]));
    let release: (r: OpsResult) => void = () => undefined;
    ctx.householdOps.mockImplementationOnce(
      () =>
        new Promise<OpsResult>((r) => {
          release = r;
        }),
    );
    await withNow({ context: ctx });
    await user.click(ev().getByRole('button', { name: REMOVE }));
    expect(ev().queryByRole('listitem')).toBeNull();
    release({ ok: false, error: { status: 500, code: 'X' } as never });
    expect(await ev().findByText(t('screens.routine.errors.generic'))).toBeVisible();
    expect(ev().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
    await waitFor(() => {
      expect(ev().getAllByRole('listitem')).toHaveLength(1);
    });
  });

  it('AC3: a failed undo shows the generic message and no undo', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(docWith([weekly]));
    await withNow({ context: ctx });
    await user.click(ev().getByRole('button', { name: REMOVE }));
    const undo = await ev().findByRole('button', { name: t('screens.routine.undo') });
    ctx.householdOps.mockImplementationOnce(() =>
      Promise.resolve({ ok: false, error: 'network' } as OpsResult),
    );
    await user.click(undo);
    expect(await ev().findByText(t('screens.routine.errors.generic'))).toBeVisible();
    expect(ev().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
  });

  it('AC3: the next write clears the undo', async () => {
    const user = userEvent.setup();
    await withNow({ context: fakeContext(docWith([weekly])) });
    await user.click(ev().getByRole('button', { name: REMOVE }));
    await ev().findByRole('button', { name: t('screens.routine.undo') });
    await openForm(user);
    await typeName(user);
    await user.click(submitBtn());
    await ev().findByText(t('screens.routine.status.saved'));
    expect(ev().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
  });

  it('AC2: a past until is hidden; a biweekly event ending before its next turn has no next line', async () => {
    await withNow({
      context: fakeContext(
        docWith([
          { ...weekly, id: 'past', label: 'Passado', until: '2025-12-09' },
          {
            ...weekly,
            id: 'short',
            label: 'Curto',
            anchor: '2025-12-08',
            every: 2,
            until: '2025-12-15',
          },
        ]),
      ),
    });
    const items = ev().getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain('Curto');
    expect(items[0]?.textContent).not.toContain('Próxima vez');
    expect(items[0]?.textContent).toContain('Até 15 de dezembro');
  });

  it('privacy: no private write and only event keys in the body', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const ctx = fakeContext();
    await withNow({ context: ctx });
    await openForm(user);
    await user.type(ev().getByLabelText(t('screens.routine.events.name')), 'Treino');
    await user.click(ev().getByRole('button', { name: t('screens.routine.events.submit') }));
    await ev().findByText(t('screens.routine.status.saved'));
    const op = lastWrite(ctx)?.[0] as unknown as { event: object };
    expect(Object.keys(op.event).sort()).toEqual(
      ['anchor', 'effect', 'every', 'id', 'label', 'meal', 'members'].sort(),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain(OWN_MARKER);
  });

  it('has no axe violations with the form open', async () => {
    const user = userEvent.setup();
    await withNow({ context: fakeContext(docWith([weekly])) });
    await openForm(user);
    await user.click(ev().getByRole('radio', { name: 'Pouco tempo para cozinhar' }));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000);
});

describe('novelty (028d AC11)', () => {
  const region = () =>
    within(screen.getByRole('region', { name: t('screens.routine.novelty.title') }));
  const LEVELS = ['none', 'usual', 'balanced', 'adventurous'] as const;

  it('shows the shared line, hint and 4 radios in order; no stored level checks Equilibrado', async () => {
    await setup();
    await ready();
    const r = region();
    expect(r.getByText(t('screens.routine.shared'))).toBeVisible();
    expect(r.getByText(t('screens.routine.novelty.hint'))).toBeVisible();
    const group = r.getByRole('group', { name: t('screens.routine.novelty.legend') });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((x) => x.closest('label')?.textContent)).toEqual(
      LEVELS.map(
        (l) =>
          t(`screens.routine.novelty.level.${l}`) + t(`screens.routine.novelty.levelHint.${l}`),
      ),
    );
    expect(
      r.getByRole('radio', { name: t('screens.routine.novelty.level.balanced') }),
    ).toBeChecked();
    expect(r.getAllByRole('status').length).toBeGreaterThan(0);
  });

  it.each(LEVELS.filter((l) => l !== 'balanced'))(
    'choosing %s sends one setNovelty and shows the stored level',
    async (level) => {
      const ctx = fakeContext();
      const user = userEvent.setup();
      await setup({ context: ctx });
      await ready();
      await user.click(
        region().getByRole('radio', { name: t(`screens.routine.novelty.level.${level}`) }),
      );
      await waitFor(() => {
        expect(ctx.householdOps).toHaveBeenCalledTimes(1);
      });
      expect(lastOps(ctx)).toEqual([{ op: 'setNovelty', level }]);
      expect(ctx.state.context.novelty).toBe(level);
      await region().findByText(t('screens.routine.status.saved'));
      expect(
        region().getByRole('radio', { name: t(`screens.routine.novelty.level.${level}`) }),
      ).toBeChecked();
    },
  );

  it('a stored level is shown checked', async () => {
    await setup({ context: fakeContext({ ...syntheticContext(), novelty: 'none' }) });
    await ready();
    expect(
      region().getByRole('radio', { name: t('screens.routine.novelty.level.none') }),
    ).toBeChecked();
  });

  it('offline sends nothing and warns', async () => {
    const ctx = fakeContext();
    const user = userEvent.setup();
    await setup({ context: ctx });
    await ready();
    act(() => {
      onlineManager.setOnline(false);
    });
    await user.click(
      region().getByRole('radio', { name: t('screens.routine.novelty.level.adventurous') }),
    );
    expect(await region().findByText(t('screens.routine.errors.offline'))).toBeVisible();
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });
});
