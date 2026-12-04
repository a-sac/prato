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

/** A fake whose `setSharing` waits for the test to settle it. */
function deferredSharing(view: HouseholdView = OWNER_FULL) {
  const household = fakeHousehold({ ok: true }, view);
  const settle: ((r: SharingResult) => void)[] = [];
  household.setSharing.mockImplementation(() => new Promise<SharingResult>((r) => settle.push(r)));
  return { household, settle };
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
    const { household, settle } = deferredSharing();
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
    settle[0]?.({ ok: true, sharing: { ...DEFAULT_SHARING, plan: true } });
    await waitFor(() => {
      expect(plan).not.toHaveAttribute('aria-disabled');
    });
    expect(plan).toBeChecked();
    expect(within(section()).getByRole('status')).toHaveTextContent(s('saved'));
    const cached = queryClient.getQueryData<HouseholdView>(householdKey);
    expect(cached?.members.find((m) => m.isSelf)?.sharing.plan).toBe(true);
    expect(cached?.members.find((m) => !m.isSelf)?.sharing.plan).toBe(false);
  });

  it('the control shows the response sharing, not the optimistic value', async () => {
    const { household, settle } = deferredSharing();
    await setup({ household });
    await userEvent.click(sw('goals'));
    settle[0]?.({ ok: true, sharing: { ...DEFAULT_SHARING, goals: false, training: true } });
    await waitFor(() => {
      expect(sw('training')).toBeChecked();
    });
    expect(sw('goals')).not.toBeChecked();
  });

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
    const { household, settle } = deferredSharing();
    await setup({ household });
    radio('off').focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(radio('trend')).toBeChecked();
    expect(household.setSharing).toHaveBeenLastCalledWith({ measurements: 'trend' });
    for (const k of ['off', 'trend', 'full'] as const) {
      expect(radio(k)).toHaveAttribute('aria-disabled', 'true');
    }
    settle[0]?.({ ok: true, sharing: { ...DEFAULT_SHARING, measurements: 'trend' } });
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
