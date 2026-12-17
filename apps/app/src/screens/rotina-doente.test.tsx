import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { ContextLoadError } from '@/context/api';
import type { OpsResult, PersonContextAndRev, PersonOpsResult } from '@/context/api';
import { personContextKey } from '@/context/me-query';
import { contextKey } from '@/context/query';
import type { HouseholdView } from '@/household/api';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { MEMBER_A, MEMBER_B, OWN_MARKER, fakeContext, syntheticContext } from '@/test/fake-context';
import { FAKE_SHARING, fakeHousehold } from '@/test/fake-household';

// Eu → Rotina da casa → Só para ti → Doente (spec 029g). Synthetic members "Ana" (caller) and "Bruno".
const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const NOW = '2025-12-10T12:00:00Z'; // Wednesday; the fake server's week starts 2025-12-08

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  vi.useRealTimers();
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

type Fake = ReturnType<typeof fakeContext>;
const sick = (id: string, from: string, to: string) => ({ id, kind: 'sick' as const, from, to });

async function setup(context: Fake = fakeContext(), auth = fakeAuth(FAKE_ME)) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', '/eu/rotina'] });
  const router = createAppRouter({
    history,
    queryClient,
    auth,
    household: fakeHousehold({ ok: true }, VIEW),
    context,
  });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 2, name: t('screens.routine.equipment.title') });
  return { queryClient, context, router };
}

const region = () => screen.getByRole('region', { name: t('screens.routine.sick.title') });
const mine = () => within(region());
const week = () => within(screen.getByRole('region', { name: t('screens.routine.week.title') }));
const ready = () => mine().findByLabelText(t('screens.routine.sick.from'));
const setDate = (label: string, value: string) => {
  fireEvent.change(mine().getByLabelText(label), { target: { value } });
};
const FROM = () => t('screens.routine.sick.from');
const TO = () => t('screens.routine.sick.to');
const submit = () => mine().getByRole('button', { name: t('screens.routine.sick.submit') });
const shareBox = () => mine().getByRole('checkbox', { name: t('screens.routine.sick.share') });
const removeName = (period: string) => t('screens.routine.removeName', { entrada: period });

/** Holds the next `meOps` call until `release()`, then answers as the fake server would. */
function holdNextMeOps(ctx: Fake) {
  const real = ctx.meOps.getMockImplementation();
  if (!real) throw new Error('fakeContext meOps has an implementation');
  let release: () => void = () => undefined;
  ctx.meOps.mockImplementationOnce(
    (ops) =>
      new Promise<PersonOpsResult>((resolve) => {
        release = () => {
          resolve(real(ops));
        };
      }),
  );
  return () => {
    release();
  };
}

describe('Só para ti: placement and list (029g)', () => {
  it('is the second section, private, with the Doente heading, hint and empty text', async () => {
    await setup();
    await ready();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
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
    expect(mine().getByText(t('screens.routine.sick.private'))).toBeVisible();
    expect(mine().queryByText(t('screens.routine.shared'))).toBeNull();
    expect(mine().getByRole('heading', { level: 3 })).toHaveTextContent(
      t('screens.routine.sick.heading'),
    );
    expect(mine().getByText(t('screens.routine.sick.hint'))).toBeVisible();
    expect(mine().getByText(t('screens.routine.sick.empty'))).toBeVisible();
    expect(mine().getByLabelText(FROM())).toHaveValue('2025-12-10');
    expect(mine().getByLabelText(TO())).toHaveValue('2025-12-10');
    expect(shareBox()).toBeChecked();
  });

  it('lists only sick periods not ended, sorted; freeMeal modes never show', async () => {
    await setup(
      fakeContext(syntheticContext(), {
        v: 1,
        modes: [
          sick('z', '2025-12-20', '2025-12-20'),
          sick('old', '2025-12-01', '2025-12-09'),
          sick('a', '2025-12-09', '2025-12-11'),
          { id: 'f', kind: 'freeMeal', date: '2025-12-12', meal: 'dinner' },
        ],
      }),
    );
    await ready();
    const items = await mine().findAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'De 9 de dezembro a 11 de dezembro' + t('screens.routine.remove'),
      '20 de dezembro' + t('screens.routine.remove'),
    ]);
    expect(
      mine().getByRole('button', { name: removeName('De 9 de dezembro a 11 de dezembro') }),
    ).toBeVisible();
  });
});

describe('Só para ti: create (029g)', () => {
  it('ticked: saves privately first, then marks home and no time for those dates only', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await setup(ctx);
    await ready();
    setDate(FROM(), '2025-12-11');
    setDate(TO(), '2025-12-12');
    await user.click(submit());
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalledTimes(1);
    });
    expect(ctx.meOps.mock.calls).toEqual([
      [[{ op: 'putPrivateMode', mode: { kind: 'sick', from: '2025-12-11', to: '2025-12-12' } }]],
    ]);
    expect(ctx.meOps.mock.invocationCallOrder[0]).toBeLessThan(
      ctx.householdOps.mock.invocationCallOrder[0] ?? 0,
    );
    expect(ctx.householdOps.mock.calls[0]?.[0]).toEqual([
      {
        op: 'setAttendance',
        memberId: MEMBER_A,
        from: '2025-12-11',
        to: '2025-12-12',
        meals: ['lunch', 'dinner'],
        value: 'home',
      },
      { op: 'setBusy', memberId: MEMBER_A, date: '2025-12-11', minutes: 0 },
      { op: 'setBusy', memberId: MEMBER_A, date: '2025-12-12', minutes: 0 },
    ]);
    // The shared write carries no id, label or reason.
    expect(JSON.stringify(ctx.householdOps.mock.calls)).not.toMatch(/sick|"id"|Doente/);
    expect(await mine().findByText(t('screens.routine.status.saved'))).toBeVisible();
    expect(mine().getByText('De 11 de dezembro a 12 de dezembro')).toBeVisible();
    const busy = week().getByRole('switch', { name: 'Pouco tempo, quinta, 11 de dezembro, Ana' });
    expect(busy).toBeChecked();
    expect(busy).toHaveAccessibleDescription(t('screens.routine.week.busyNone'));
    // The form resets to today, ticked.
    expect(mine().getByLabelText(FROM())).toHaveValue('2025-12-10');
    expect(shareBox()).toBeChecked();
  });

  it('unticked: only the private write; the shared document is untouched', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await setup(ctx);
    await ready();
    const before = JSON.stringify(ctx.state);
    await user.click(shareBox());
    await user.click(submit());
    expect(await mine().findByText(t('screens.routine.status.saved'))).toBeVisible();
    expect(ctx.meOps).toHaveBeenCalledTimes(1);
    expect(ctx.householdOps).not.toHaveBeenCalled();
    expect(JSON.stringify(ctx.state)).toBe(before);
  });

  it('a long period is sent in requests of at most 50 ops, in order', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await setup(ctx);
    await ready();
    setDate(TO(), '2026-02-09'); // 62 days: 1 attendance op + 62 busy ops
    await user.click(submit());
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalledTimes(2);
    });
    const sizes = ctx.householdOps.mock.calls.map((c) => c[0].length);
    expect(sizes).toEqual([50, 13]);
    expect(ctx.state.context.busy).toHaveLength(62);
  });

  it('a failed shared write keeps the private one and shows the partial message', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    ctx.householdOps.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'network' } as OpsResult),
    );
    await setup(ctx);
    await ready();
    await user.click(submit());
    expect(await mine().findByText(t('screens.routine.sick.partial'))).toBeVisible();
    expect(ctx.personState.context.modes).toHaveLength(1);
    expect(mine().getByText('10 de dezembro')).toBeVisible();
  });

  it('a failed private write sends nothing shared and maps the error', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    ctx.meOps.mockImplementation(() =>
      Promise.resolve({
        ok: false,
        error: { status: 409, code: 'CONTEXT_CONFLICT' },
      } as PersonOpsResult),
    );
    await setup(ctx);
    await ready();
    await user.click(submit());
    expect(await mine().findByText(t('screens.routine.errors.conflict'))).toBeVisible();
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('validation: a last day before the first shows rangeOrder under Até, focused; nothing sent', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await setup(ctx);
    await ready();
    setDate(FROM(), '2025-12-12');
    setDate(TO(), '2025-12-11');
    await user.click(submit());
    const to = mine().getByLabelText(TO());
    expect(to).toHaveAccessibleDescription(t('screens.routine.errors.issue.rangeOrder'));
    await waitFor(() => {
      expect(to).toHaveFocus();
    });
    setDate(FROM(), '');
    await user.click(submit());
    expect(mine().getByLabelText(FROM())).toHaveAccessibleDescription(
      t('screens.routine.away.dateMissing'),
    );
    expect(ctx.meOps).not.toHaveBeenCalled();
  });

  it('Guardar is aria-disabled while saving and a second tap sends nothing', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    ctx.meOps.mockImplementation(() => new Promise<PersonOpsResult>(() => undefined));
    await setup(ctx);
    await ready();
    await user.click(submit());
    await waitFor(() => {
      expect(submit()).toHaveAttribute('aria-disabled', 'true');
    });
    await user.click(submit());
    expect(ctx.meOps).toHaveBeenCalledTimes(1);
  });

  it('offline sends nothing and warns', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    await setup(ctx);
    await ready();
    onlineManager.setOnline(false);
    await user.click(submit());
    expect(await mine().findByText(t('screens.routine.errors.offline'))).toBeVisible();
    expect(ctx.meOps).not.toHaveBeenCalled();
  });
});

describe('Só para ti: leaving the screen mid-save (029g)', () => {
  it('the shared marking still goes out, in every chunk, after the section unmounts', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    const release = holdNextMeOps(ctx);
    const { router } = await setup(ctx);
    await ready();
    setDate(TO(), '2026-02-09'); // two household requests
    await user.click(submit());
    await waitFor(() => {
      expect(ctx.meOps).toHaveBeenCalledTimes(1);
    });
    await act(() => router.navigate({ to: '/hoje' }));
    expect(screen.queryByRole('region', { name: t('screens.routine.sick.title') })).toBeNull();
    release();
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalledTimes(2);
    });
    expect(ctx.personState.context.modes).toHaveLength(1);
    expect(ctx.state.context.busy).toHaveLength(62);
  });

  it('a shared failure after leaving shows the partial message on return', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    ctx.householdOps.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'network' } as OpsResult),
    );
    const release = holdNextMeOps(ctx);
    const { router } = await setup(ctx);
    await ready();
    await user.click(submit());
    await waitFor(() => {
      expect(ctx.meOps).toHaveBeenCalledTimes(1);
    });
    await act(() => router.navigate({ to: '/hoje' }));
    release();
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalledTimes(1);
    });
    await act(() => router.navigate({ to: '/eu/rotina' }));
    expect(await mine().findByText(t('screens.routine.sick.partial'))).toBeVisible();
  });
});

describe('Só para ti: remove (029g)', () => {
  it('removes at once with Desfazer; shared entries stay; undo re-puts the same id', async () => {
    const user = userEvent.setup();
    const mode = sick('s-1', '2025-12-11', '2025-12-12');
    const doc = {
      ...syntheticContext(),
      busy: [{ memberId: MEMBER_A, date: '2025-12-11', minutes: 0 }],
    };
    const ctx = fakeContext(doc, { v: 1, modes: [mode] });
    await setup(ctx);
    const period = 'De 11 de dezembro a 12 de dezembro';
    await user.click(await mine().findByRole('button', { name: removeName(period) }));
    expect(ctx.meOps.mock.calls[0]?.[0]).toEqual([{ op: 'removePrivateMode', id: 's-1' }]);
    const undo = await mine().findByRole('button', { name: t('screens.routine.undo') });
    expect(mine().getByText(t('screens.routine.sick.removed'))).toBeVisible();
    expect(mine().getByText(t('screens.routine.sick.empty'))).toBeVisible();
    await waitFor(() => {
      expect(undo).toHaveFocus();
    });
    expect(ctx.householdOps).not.toHaveBeenCalled();
    expect(ctx.state.context.busy).toHaveLength(1);
    await user.click(undo);
    await waitFor(() => {
      expect(ctx.meOps.mock.calls[1]?.[0]).toEqual([{ op: 'putPrivateMode', mode }]);
    });
    const back = await mine().findByRole('button', { name: removeName(period) });
    await waitFor(() => {
      expect(back).toHaveFocus();
    });
    expect(ctx.personState.context.modes).toEqual([mode]);
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('a failed remove has no undo and the period returns', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(syntheticContext(), {
      v: 1,
      modes: [sick('s-1', '2025-12-11', '2025-12-11')],
    });
    ctx.meOps.mockImplementation(() =>
      Promise.resolve({ ok: false, error: 'network' } as PersonOpsResult),
    );
    await setup(ctx);
    await user.click(await mine().findByRole('button', { name: removeName('11 de dezembro') }));
    expect(await mine().findByText(t('screens.routine.errors.generic'))).toBeVisible();
    expect(await mine().findByRole('button', { name: removeName('11 de dezembro') })).toBeVisible();
    expect(mine().queryByRole('button', { name: t('screens.routine.undo') })).toBeNull();
  });
});

describe('Só para ti: privacy, cache and load (029g)', () => {
  it('the private entry is its own cache key; the shared cache never holds private modes', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext(syntheticContext(), {
      v: 1,
      modes: [sick('s-private', '2025-12-20', '2025-12-21')],
    });
    const { queryClient } = await setup(ctx);
    await mine().findByRole('listitem');
    expect(
      Object.keys(queryClient.getQueryData(personContextKey(FAKE_ME.userId)) ?? {}).sort(),
    ).toEqual(['context', 'rev']);
    await user.click(submit());
    await waitFor(() => {
      expect(ctx.householdOps).toHaveBeenCalled();
    });
    const shared = JSON.stringify(queryClient.getQueryData(contextKey));
    expect(shared).not.toContain('s-private');
    expect(shared).not.toContain('sick');
    expect(shared).not.toContain(OWN_MARKER);
    expect(document.body.innerHTML).not.toContain(OWN_MARKER);
    expect(document.body.innerHTML).not.toContain('s-private');
  });

  it('an identity change drops the private cache', async () => {
    const { queryClient } = await setup();
    await ready();
    expect(queryClient.getQueryData(personContextKey(FAKE_ME.userId))).toBeDefined();
    act(() => {
      queryClient.setQueryData(meKey, { ...FAKE_ME, userId: `${FAKE_ME.userId}-other` });
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(personContextKey(FAKE_ME.userId))).toBeUndefined();
    });
  });

  it('an identity change while outside the app layout never shows the previous identity', async () => {
    const period = 'De 11 de dezembro a 12 de dezembro';
    const ctx = fakeContext(syntheticContext(), {
      v: 1,
      modes: [sick('s-1', '2025-12-11', '2025-12-12')],
    });
    let who = FAKE_ME;
    const { queryClient, router } = await setup(
      ctx,
      fakeAuth(() => Promise.resolve(who)),
    );
    expect(await mine().findByText(period)).toBeVisible();
    const fetches = ctx.me.mock.calls.length;
    // Leave to an auth route (no session watch mounted there); another member signs in meanwhile.
    await act(async () => {
      await router.navigate({ to: '/autorizar' });
    });
    expect(screen.queryByRole('region', { name: t('screens.routine.sick.title') })).toBeNull();
    ctx.personState.context = { v: 1, modes: [] };
    who = { ...FAKE_ME, userId: `${FAKE_ME.userId}-other` };
    act(() => {
      queryClient.setQueryData(meKey, who);
    });
    await act(async () => {
      await router.navigate({ to: '/eu/rotina' });
    });
    await ready();
    expect(await mine().findByText(t('screens.routine.sick.empty'))).toBeVisible();
    expect(screen.queryByText(period)).toBeNull();
    expect(ctx.me.mock.calls.length).toBeGreaterThan(fetches);
  });

  it('a write in flight across an identity change never reaches the new identity', async () => {
    const user = userEvent.setup();
    const mode = sick('s-1', '2025-12-11', '2025-12-12');
    const period = 'De 11 de dezembro a 12 de dezembro';
    const ctx = fakeContext(syntheticContext(), { v: 1, modes: [mode] });
    let who = FAKE_ME;
    const { queryClient } = await setup(
      ctx,
      fakeAuth(() => Promise.resolve(who)),
    );
    await user.click(await mine().findByRole('button', { name: removeName(period) }));
    const undo = await mine().findByRole('button', { name: t('screens.routine.undo') });
    // The re-put carries the id, so it would be overlaid if another identity saw it pending.
    const release = holdNextMeOps(ctx);
    await user.click(undo);
    await waitFor(() => {
      expect(ctx.meOps).toHaveBeenCalledTimes(2);
    });
    // Another member signs in on this device; the server now answers with their (empty) document.
    const firstDoc = structuredClone(ctx.personState.context);
    ctx.personState.context = { v: 1, modes: [] };
    who = { ...FAKE_ME, userId: `${FAKE_ME.userId}-other` };
    act(() => {
      queryClient.setQueryData(meKey, who);
    });
    // The screen is rebuilt for the new identity: look the section up again.
    await waitFor(() => {
      expect(mine().getByText(t('screens.routine.sick.empty'))).toBeVisible();
    });
    expect(mine().queryByText(period)).toBeNull();
    // The first member's write lands late: its document must not enter the new identity's cache.
    ctx.personState.context = firstDoc;
    release();
    await waitFor(() => {
      expect(ctx.meOps.mock.results[1]?.type).toBe('return');
    });
    await act(async () => {
      await (ctx.meOps.mock.results[1]?.value as Promise<PersonOpsResult>);
    });
    const cached = queryClient.getQueryData<PersonContextAndRev>(personContextKey(who.userId));
    expect(cached?.context.modes ?? []).toEqual([]);
    expect(queryClient.getQueryData(personContextKey(FAKE_ME.userId))).toBeUndefined();
    expect(mine().queryByText(period)).toBeNull();
    expect(ctx.householdOps).not.toHaveBeenCalled();
  });

  it('a failed private load shows an inline error with retry; the shared sections stay', async () => {
    const user = userEvent.setup();
    const ctx = fakeContext();
    const good = ctx.me.getMockImplementation();
    ctx.me.mockRejectedValue(new ContextLoadError(500));
    await setup(ctx);
    expect(
      await mine().findByText(t('screens.routine.sick.loadError'), undefined, { timeout: 3000 }),
    ).toBeVisible();
    expect(screen.getByRole('region', { name: t('screens.routine.week.title') })).toBeVisible();
    if (good) ctx.me.mockImplementation(good);
    await user.click(mine().getByRole('button', { name: t('screens.routine.sick.retry') }));
    expect(await ready()).toBeVisible();
  });

  it('401 on the private load invalidates `me`', async () => {
    const ctx = fakeContext();
    ctx.me.mockImplementation(() => Promise.reject(new ContextLoadError(401)));
    const { queryClient } = await setup(ctx);
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(
      () => {
        expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
      },
      { timeout: 4000 },
    );
  });

  it('has no axe violations with a listed period', async () => {
    await setup(
      fakeContext(syntheticContext(), { v: 1, modes: [sick('s-1', '2025-12-11', '2025-12-12')] }),
    );
    await mine().findByRole('listitem');
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000);
});
