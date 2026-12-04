import { DEFAULT_SHARING } from '@prato/domain';
import type { SharingPrefs } from '@prato/domain';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/auth/api';
import { markSignedOut } from '@/auth/continuation';
import type { HouseholdApi, HouseholdView, SharingResult } from '@/household/api';
import { householdKey } from '@/household/query';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { OWNER_FULL, PARTNER_VIEW, fakeHousehold } from '@/test/fake-household';

// Spec 012f: Eu → Casa → "O que partilho" (AC16–AC20, P3).

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const PARTNER_ME: Me = {
  ...FAKE_ME,
  userId: 'u-b',
  name: 'Pessoa B',
  email: 'b@example.com',
  household: { id: 'h-1', name: 'Casa Teste', role: 'partner' },
};

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

async function setup({
  household = fakeHousehold({ ok: true }, OWNER_FULL),
  me = FAKE_ME,
}: { household?: HouseholdApi; me?: Me } = {}) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', '/eu/casa'] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(me), household });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('list', { name: t('screens.household.home.members') });
  return { router, queryClient };
}

const s = (k: string) => t(`screens.household.sharing.${k}` as MessageKey);
const section = () => screen.getByRole('region', { name: s('title') });
const sw = (k: string) => screen.getByRole('switch', { name: s(`${k}.label`) });
const radio = (k: 'off' | 'trend' | 'full') =>
  screen.getByRole('radio', { name: new RegExp(`^${s(`measurements.${k}`)}`) });
const axeClean = async () => {
  expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
};

/**
 * A fake whose `setSharing` waits for the test to settle it, backed by a fake server row: `commit`
 * applies a patch to it (as the real PATCH does before answering) and `get` reads it back.
 */
function deferredSharing(view: HouseholdView = OWNER_FULL) {
  const server = structuredClone(view);
  const household = fakeHousehold({ ok: true }, () => Promise.resolve(structuredClone(server)));
  const settle: ((r: SharingResult) => void)[] = [];
  household.setSharing.mockImplementation(() => new Promise<SharingResult>((r) => settle.push(r)));
  const commit = (patch: Partial<SharingPrefs>): SharingPrefs => {
    const self = server.members.find((m) => m.isSelf);
    if (!self) throw new Error('no own row');
    self.sharing = { ...self.sharing, ...patch };
    return { ...self.sharing };
  };
  return { household, settle, commit };
}

describe('"O que partilho" copy and controls (012f AC16, AC17, AC19)', () => {
  it('every member gets the section with the intro, the groups, the switches and the notes', async () => {
    await setup();
    const region = section();
    for (const k of ['intro', 'privateByDefault']) {
      expect(within(region).getByText(s(k))).toBeInTheDocument();
    }
    expect(within(region).getByRole('heading', { name: s('groups.meals') })).toBeInTheDocument();
    expect(within(region).getByRole('heading', { name: s('groups.diet') })).toBeInTheDocument();
    for (const k of ['readOnly', 'noUnsee', 'shopping', 'claude']) {
      expect(within(region).getByText(s(`notes.${k}`))).toBeInTheDocument();
    }
    await axeClean();
    cleanup();
    await setup({ household: fakeHousehold({ ok: true }, PARTNER_VIEW), me: PARTNER_ME });
    expect(section()).toBeInTheDocument();
  });

  it('native switches: label, description in aria-describedby, ≥ 44 px row, own initial values', async () => {
    const view = structuredClone(OWNER_FULL);
    const self = view.members[0];
    if (self) self.sharing = { ...DEFAULT_SHARING, plan: true, measurements: 'trend' };
    // The other member's values must never seed the controls.
    const other = view.members[1];
    if (other) other.sharing = { ...DEFAULT_SHARING, personalMeals: false, goals: true };
    await setup({ household: fakeHousehold({ ok: true }, view) });
    const expected: Record<string, boolean> = {
      personalMeals: true,
      portions: true,
      plan: true,
      goals: false,
      logs: false,
      supplements: false,
      training: false,
    };
    for (const [k, on] of Object.entries(expected)) {
      const input = sw(k);
      expect(input.tagName).toBe('INPUT');
      expect(input).toHaveAttribute('type', 'checkbox');
      expect(input).toHaveAttribute('switch');
      expect(input).toHaveAttribute('role', 'switch');
      expect((input as HTMLInputElement).checked).toBe(on);
      expect(input).toHaveAccessibleDescription(s(`${k}.description`));
      expect(input.closest('label')).toHaveClass('min-h-11');
    }
    const group = screen.getByRole('group', { name: s('measurements.legend') });
    expect(group.tagName).toBe('FIELDSET');
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    expect(radio('trend')).toBeChecked();
    expect(radio('trend')).toHaveAccessibleDescription(s('measurements.trendDescription'));
    expect(radio('full')).toHaveAccessibleDescription(s('measurements.fullDescription'));
    for (const r of within(group).getAllByRole('radio')) {
      expect(r.closest('label')).toHaveClass('min-h-11');
    }
  });

  it('a view without an own row renders no switches (fail closed)', async () => {
    const view: HouseholdView = {
      ...OWNER_FULL,
      members: OWNER_FULL.members.map((m) => ({ ...m, isSelf: false })),
    };
    await setup({ household: fakeHousehold({ ok: true }, view) });
    expect(screen.queryAllByRole('switch')).toEqual([]);
    expect(screen.queryAllByRole('radio')).toEqual([]);
  });
});

describe('save on change (012f AC18, P3)', () => {
  it('Space toggles; only that key is sent; aria-disabled while in flight; "Guardado." after 200', async () => {
    const { household, settle, commit } = deferredSharing();
    const { queryClient } = await setup({ household });
    const plan = sw('plan');
    plan.focus();
    await userEvent.keyboard(' ');
    expect(plan).toBeChecked();
    expect(plan).toHaveAttribute('aria-disabled', 'true');
    expect(household.setSharing).toHaveBeenCalledTimes(1);
    expect(household.setSharing).toHaveBeenLastCalledWith({ plan: true });
    // A second tap while in flight does nothing.
    await userEvent.click(plan);
    expect(plan).toBeChecked();
    expect(household.setSharing).toHaveBeenCalledTimes(1);
    settle[0]?.({ ok: true, sharing: commit({ plan: true }) });
    await waitFor(() => {
      expect(plan).not.toHaveAttribute('aria-disabled');
    });
    expect(plan).toBeChecked();
    expect(within(section()).getByRole('status')).toHaveTextContent(s('saved'));
    const cached = queryClient.getQueryData<HouseholdView>(householdKey);
    expect(cached?.members.find((m) => m.isSelf)?.sharing.plan).toBe(true);
    expect(cached?.members.find((m) => !m.isSelf)?.sharing.plan).toBe(false);
  });

  it('the control shows the response value of the sent key, and takes no other key from it', async () => {
    const { household, settle } = deferredSharing();
    await setup({ household });
    await userEvent.click(sw('goals'));
    settle[0]?.({ ok: true, sharing: { ...DEFAULT_SHARING, goals: false, training: true } });
    await waitFor(() => {
      expect(sw('goals')).not.toHaveAttribute('aria-disabled');
    });
    expect(sw('goals')).not.toBeChecked();
    expect(sw('training')).not.toBeChecked();
  });

  it('two saves settled in reverse order: both controls and the cache end on the server value', async () => {
    const { household, settle, commit } = deferredSharing();
    const { queryClient } = await setup({ household });
    // Hold the re-read so the merge itself is checked before the final GET lands.
    const gets: (() => void)[] = [];
    const real = household.get.getMockImplementation();
    household.get.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          gets.push(() => {
            real?.().then(resolve, reject);
          });
        }),
    );
    await userEvent.click(sw('plan'));
    await userEvent.click(sw('goals'));
    expect(household.setSharing).toHaveBeenCalledTimes(2);
    // The server commits plan first, then goals; the responses arrive goals first.
    const afterPlan = commit({ plan: true });
    const afterGoals = commit({ goals: true });
    settle[1]?.({ ok: true, sharing: afterGoals });
    settle[0]?.({ ok: true, sharing: afterPlan });
    await waitFor(() => {
      expect(sw('plan')).not.toHaveAttribute('aria-disabled');
    });
    expect(sw('goals')).not.toHaveAttribute('aria-disabled');
    expect(sw('plan')).toBeChecked();
    expect(sw('goals')).toBeChecked();
    let self = queryClient.getQueryData<HouseholdView>(householdKey)?.members.find((m) => m.isSelf);
    expect(self?.sharing).toMatchObject({ plan: true, goals: true });
    // One re-read once nothing is in flight.
    expect(gets).toHaveLength(1);
    gets[0]?.();
    await waitFor(() => {
      expect(queryClient.getQueryState(householdKey)?.fetchStatus).toBe('idle');
    });
    self = queryClient.getQueryData<HouseholdView>(householdKey)?.members.find((m) => m.isSelf);
    expect(self?.sharing).toMatchObject({ plan: true, goals: true });
    expect(sw('goals')).toBeChecked();
  });

  it('a GET that started before the save and resolves after it is discarded', async () => {
    const { household, settle, commit } = deferredSharing();
    const { queryClient } = await setup({ household });
    let stale: ((v: HouseholdView) => void) | undefined;
    household.get.mockImplementationOnce(
      () =>
        new Promise<HouseholdView>((r) => {
          stale = r;
        }),
    );
    void queryClient.invalidateQueries({ queryKey: householdKey });
    await waitFor(() => {
      expect(stale).toBeDefined();
    });
    await userEvent.click(sw('plan'));
    settle[0]?.({ ok: true, sharing: commit({ plan: true }) });
    stale?.(structuredClone(OWNER_FULL));
    await waitFor(() => {
      expect(sw('plan')).not.toHaveAttribute('aria-disabled');
    });
    await waitFor(() => {
      expect(queryClient.getQueryState(householdKey)?.fetchStatus).toBe('idle');
    });
    expect(sw('plan')).toBeChecked();
    const self = queryClient
      .getQueryData<HouseholdView>(householdKey)
      ?.members.find((m) => m.isSelf);
    expect(self?.sharing.plan).toBe(true);
  });

  it('a failure that the server did apply shows the applied value after a re-read', async () => {
    const { household, settle, commit } = deferredSharing();
    await setup({ household });
    const gets = household.get.mock.calls.length;
    await userEvent.click(sw('plan'));
    // The PATCH committed but the response was lost.
    commit({ plan: true });
    settle[0]?.({ ok: false, error: 'network' });
    await waitFor(() => {
      expect(within(section()).getByRole('alert')).toHaveTextContent(s('failed'));
    });
    await waitFor(() => {
      expect(sw('plan')).not.toHaveAttribute('aria-disabled');
    });
    expect(household.get.mock.calls.length).toBeGreaterThan(gets);
    expect(sw('plan')).toBeChecked();
  });

  it('after a failure the control stays aria-disabled until the re-read settles', async () => {
    const { household, settle } = deferredSharing();
    await setup({ household });
    let release: (() => void) | undefined;
    const real = household.get.getMockImplementation();
    household.get.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          release = () => {
            real?.().then(resolve, reject);
          };
        }),
    );
    await userEvent.click(sw('logs'));
    settle[0]?.({ ok: false, error: { status: 500, code: undefined } });
    await waitFor(() => {
      expect(release).toBeDefined();
    });
    expect(sw('logs')).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(sw('logs'));
    expect(household.setSharing).toHaveBeenCalledTimes(1);
    release?.();
    await waitFor(() => {
      expect(sw('logs')).not.toHaveAttribute('aria-disabled');
    });
    expect(sw('logs')).not.toBeChecked();
  });

  it('lost response plus a failed re-read: the control stays held until a re-read succeeds', async () => {
    const { household, settle, commit } = deferredSharing();
    const { queryClient } = await setup({ household });
    const real = household.get.getMockImplementation();
    household.get.mockRejectedValue(new Error('offline'));
    await userEvent.click(sw('logs'));
    // The server turned logs on, but the response and the re-read are both lost.
    commit({ logs: true });
    settle[0]?.({ ok: false, error: 'network' });
    await waitFor(
      () => {
        expect(within(section()).getByRole('alert')).toHaveTextContent(s('unconfirmed'));
      },
      { timeout: 4000 },
    );
    const self = queryClient
      .getQueryData<HouseholdView>(householdKey)
      ?.members.find((m) => m.isSelf);
    expect(self?.sharing.logs).toBe(false);
    // Never re-enabled on the stale "off" value.
    expect(sw('logs')).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(sw('logs'));
    expect(household.setSharing).toHaveBeenCalledTimes(1);
    // Back online: the re-read succeeds and the control shows the server value.
    if (real) household.get.mockImplementation(real);
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await waitFor(() => {
      expect(sw('logs')).not.toHaveAttribute('aria-disabled');
    });
    expect(sw('logs')).toBeChecked();
    expect(within(section()).getByRole('alert')).not.toHaveTextContent(s('unconfirmed'));
  }, 10_000);

  it('leaving while unconfirmed and re-entering never shows the stale switch (fail closed)', async () => {
    const { household, settle, commit } = deferredSharing();
    const { router, queryClient } = await setup({ household });
    const real = household.get.getMockImplementation();
    household.get.mockRejectedValue(new Error('offline'));
    await userEvent.click(sw('logs'));
    commit({ logs: true });
    settle[0]?.({ ok: false, error: 'network' });
    await waitFor(
      () => {
        expect(within(section()).getByRole('alert')).toHaveTextContent(s('unconfirmed'));
      },
      { timeout: 4000 },
    );
    await router.navigate({ to: '/eu' });
    await waitFor(() => {
      expect(screen.queryByRole('switch', { name: s('logs.label') })).not.toBeInTheDocument();
    });
    expect(queryClient.getQueryData(householdKey)).toBeUndefined();
    // Re-enter with the read still failing: the error state with retry, never the stale row.
    await router.navigate({ to: '/eu/casa' });
    await screen.findByRole('button', { name: t('states.error.retry') }, { timeout: 5000 });
    expect(screen.queryByRole('switch', { name: s('logs.label') })).not.toBeInTheDocument();
    // The read recovers: the server value, enabled.
    if (real) household.get.mockImplementation(real);
    await userEvent.click(screen.getByRole('button', { name: t('states.error.retry') }));
    await waitFor(() => {
      expect(sw('logs')).toBeChecked();
    });
    expect(sw('logs')).not.toHaveAttribute('aria-disabled');
  }, 20_000);

  it('any failure reverts to the last server value with a danger Notice', async () => {
    const failures: SharingResult[] = [
      { ok: false, error: 'network' },
      { ok: false, error: { status: 400, code: 'INVALID_SHARING' } },
      { ok: false, error: { status: 500, code: undefined } },
    ];
    for (const failure of failures) {
      const household = fakeHousehold({ ok: true }, OWNER_FULL);
      household.setSharing.mockResolvedValue(failure);
      await setup({ household });
      await userEvent.click(sw('personalMeals'));
      await waitFor(() => {
        expect(sw('personalMeals')).toBeChecked();
      });
      expect(within(section()).getByRole('alert')).toHaveTextContent(s('failed'));
      expect(document.body.textContent).not.toContain('INVALID_SHARING');
      cleanup();
    }
  });

  it('a rejected setSharing also reverts', async () => {
    const household = fakeHousehold({ ok: true }, OWNER_FULL);
    household.setSharing.mockRejectedValue(new Error('x'));
    await setup({ household });
    await userEvent.click(sw('logs'));
    await waitFor(() => {
      expect(within(section()).getByRole('alert')).toHaveTextContent(s('failed'));
    });
    await waitFor(() => {
      expect(sw('logs')).not.toHaveAttribute('aria-disabled');
    });
    expect(sw('logs')).not.toBeChecked();
  });

  it('offline: no request, the control does not change, a warning', async () => {
    const household = fakeHousehold({ ok: true }, OWNER_FULL);
    await setup({ household });
    onlineManager.setOnline(false);
    await userEvent.click(sw('supplements'));
    expect(sw('supplements')).not.toBeChecked();
    await userEvent.click(radio('full'));
    expect(radio('off')).toBeChecked();
    expect(household.setSharing).not.toHaveBeenCalled();
    const status = within(section())
      .getAllByRole('status')
      .find((el) => el.textContent === s('offline'));
    expect(status).toBeDefined();
    expect(status?.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'warning');
  });

  it('Medidas radios: arrows select and save only { measurements }; all three aria-disabled in flight', async () => {
    const { household, settle, commit } = deferredSharing();
    await setup({ household });
    radio('off').focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(radio('trend')).toBeChecked();
    expect(household.setSharing).toHaveBeenLastCalledWith({ measurements: 'trend' });
    for (const k of ['off', 'trend', 'full'] as const) {
      expect(radio(k)).toHaveAttribute('aria-disabled', 'true');
    }
    settle[0]?.({ ok: true, sharing: commit({ measurements: 'trend' }) });
    await waitFor(() => {
      expect(radio('full')).not.toHaveAttribute('aria-disabled');
    });
    expect(radio('trend')).toBeChecked();
  });

  it('P3: every request body carries one own sharing key and never a person id', async () => {
    const household = fakeHousehold({ ok: true }, PARTNER_VIEW);
    await setup({ household, me: PARTNER_ME });
    for (const k of [
      'personalMeals',
      'portions',
      'plan',
      'goals',
      'logs',
      'supplements',
      'training',
    ]) {
      await userEvent.click(sw(k));
      await waitFor(() => {
        expect(sw(k)).not.toHaveAttribute('aria-disabled');
      });
    }
    await userEvent.click(radio('full'));
    await waitFor(() => {
      expect(household.setSharing).toHaveBeenCalledTimes(8);
    });
    for (const [body] of household.setSharing.mock.calls) {
      expect(Object.keys(body)).toHaveLength(1);
      const json = JSON.stringify(body);
      expect(json).not.toMatch(/p-a|p-b|personId|id"/);
    }
    // Every control on the screen is one of the caller's own switches or radios.
    const main = screen.getByRole('main');
    expect(within(main).queryAllByRole('button')).toEqual([]);
    expect(within(main).queryAllByRole('textbox')).toEqual([]);
    expect(within(main).getAllByRole('switch')).toHaveLength(7);
    await axeClean();
  });
});

describe('the other member (012f AC20)', () => {
  const withOther = (sharing: SharingPrefs) => {
    const view = structuredClone(OWNER_FULL);
    const other = view.members[1];
    if (other) other.sharing = sharing;
    return fakeHousehold({ ok: true }, view);
  };

  it('read-only "Partilha contigo" in their member row, diet categories in order', async () => {
    await setup({
      household: withOther({
        ...DEFAULT_SHARING,
        training: true,
        plan: true,
        measurements: 'trend',
      }),
    });
    const rows = within(
      screen.getByRole('list', { name: t('screens.household.home.members') }),
    ).getAllByRole('listitem');
    expect(rows[1]).toHaveTextContent(
      'Partilha contigo: Plano alimentar, Medidas (só a tendência) e Treino',
    );
    expect(rows[0]).not.toHaveTextContent('Partilha contigo');
    const other = rows[1];
    if (!other) throw new Error('no other member row');
    expect(within(other).queryAllByRole('switch')).toEqual([]);
  });

  it('nothing shared → "Não partilha dados de dieta contigo."; a category turned off disappears on the next load', async () => {
    const household = withOther({ ...DEFAULT_SHARING, plan: true });
    const { queryClient } = await setup({ household });
    expect(screen.getByText('Partilha contigo: Plano alimentar')).toBeInTheDocument();
    const next = structuredClone(OWNER_FULL);
    household.get.mockResolvedValue(next);
    await queryClient.invalidateQueries({ queryKey: householdKey });
    await screen.findByText(s('sharesNothing'));
    expect(screen.queryByText(/Partilha contigo/)).toBeNull();
  });
});
