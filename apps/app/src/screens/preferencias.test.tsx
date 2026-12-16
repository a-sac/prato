// Spec 028d AC10: Eu → Preferências alimentares, "Prefiro evitar" and "Pequeno-almoço e lanches".
import { AVOIDABLE_TAGS, CHOOSABLE_SLOTS, defaultFoodPrefs } from '@prato/domain';
import type { FoodPrefs } from '@prato/domain';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { PrefsLoadError, createPrefsApi, parsePrefsWrite } from '@/prefs/api';
import type { PrefsOpsResult, StoredPrefs } from '@/prefs/api';
import { AVOID_LABEL, SLOT_LABEL } from '@/prefs/labels';
import { prefsKey } from '@/prefs/query';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import { fakePrefs } from '@/test/fake-prefs';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
  document.title = '';
});

type Fake = ReturnType<typeof fakePrefs>;

async function setup({
  prefs = fakePrefs(),
  path = '/eu/preferencias',
}: { prefs?: Fake | ReturnType<typeof createPrefsApi>; path?: string } = {}) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), prefs });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

const ready = () =>
  screen.findByRole('heading', { level: 2, name: t('screens.prefs.avoid.title') });
const region = (key: 'avoid' | 'slots') =>
  within(screen.getByRole('region', { name: t(`screens.prefs.${key}.title`) }));
const avoidChip = (tag: (typeof AVOIDABLE_TAGS)[number]) =>
  region('avoid').getByRole('checkbox', { name: t(AVOID_LABEL[tag]) });
const slotChip = (slot: (typeof CHOOSABLE_SLOTS)[number]) =>
  region('slots').getByRole('checkbox', { name: t(SLOT_LABEL[slot]) });
const withPrefs = (patch: Partial<FoodPrefs>) => ({ ...defaultFoodPrefs(), ...patch });

describe('entry and layout', () => {
  it('Eu has the row under Rotina da casa; the screen has h1, title, back link and intro', async () => {
    const user = userEvent.setup();
    await setup({ path: '/eu' });
    const links = within(screen.getByRole('main'))
      .getAllByRole('link')
      .map((l) => l.textContent);
    expect(links[links.indexOf(t('screens.routine.row')) + 1]).toBe(t('screens.prefs.row'));
    await user.click(screen.getByRole('link', { name: t('screens.prefs.row') }));
    await ready();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent(t('screens.prefs.title'));
    await waitFor(() => {
      expect(h1).toHaveFocus();
    });
    expect(document.title).toBe(t('shell.pageTitle', { page: t('screens.prefs.title') }));
    expect(
      within(screen.getByRole('main')).getByRole('link', {
        name: t('screens.household.home.back'),
      }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('navigation')).getByRole('link', { name: t('nav.me') }),
    ).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText(t('screens.prefs.intro'))).toBeVisible();
    // Interim until 028c ships Alergias and Intolerâncias.
    expect(screen.getByText(t('screens.prefs.allergiesLater'))).toBeVisible();
    expect(screen.getAllByText(t('screens.prefs.private'))).toHaveLength(2);
  });

  it('a failed load shows ErrorState; retry loads the screen', async () => {
    const user = userEvent.setup();
    const prefs = fakePrefs();
    const good = prefs.get.getMockImplementation();
    prefs.get.mockRejectedValue(new PrefsLoadError(500));
    const { queryClient } = await setup({ prefs });
    queryClient.setDefaultOptions({ queries: { retry: false } });
    const retry = await screen.findByRole(
      'button',
      { name: t('states.error.retry') },
      { timeout: 3000 },
    );
    expect(screen.getByText(t('screens.prefs.status.loadFailed'))).toBeVisible();
    if (good) prefs.get.mockImplementation(good);
    await user.click(retry);
    await ready();
  });

  it('401 on load invalidates `me`', async () => {
    const prefs = fakePrefs();
    prefs.get.mockRejectedValue(new PrefsLoadError(401));
    const { queryClient } = await setup({ prefs });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(
      () => {
        expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
      },
      { timeout: 4000 },
    );
  });
});

describe('Prefiro evitar (AC10)', () => {
  it('shows one chip per AVOIDABLE_TAGS in order with the soft hint; none ticked by default', async () => {
    await setup();
    await ready();
    const chips = region('avoid').getAllByRole('checkbox');
    expect(chips.map((c) => c.closest('label')?.textContent)).toEqual(
      AVOIDABLE_TAGS.map((tag) => t(AVOID_LABEL[tag])),
    );
    for (const c of chips) expect(c).not.toBeChecked();
    expect(region('avoid').getByText(t('screens.prefs.avoid.hint'))).toBeVisible();
  });

  it('ticking and unticking sends setAvoidTag and shows "Guardado." in that section only', async () => {
    const prefs = fakePrefs();
    const user = userEvent.setup();
    await setup({ prefs });
    await ready();
    await user.click(avoidChip('spicy'));
    await waitFor(() => {
      expect(prefs.ops).toHaveBeenCalledWith([{ op: 'setAvoidTag', tag: 'spicy', avoid: true }]);
    });
    expect(await region('avoid').findByText(t('screens.prefs.status.saved'))).toBeVisible();
    expect(region('slots').queryByText(t('screens.prefs.status.saved'))).toBeNull();
    expect(avoidChip('spicy')).toBeChecked();
    expect(prefs.state.prefs.avoidTags).toEqual(['spicy']);
    await user.click(avoidChip('spicy'));
    await waitFor(() => {
      expect(prefs.state.prefs.avoidTags).toEqual([]);
    });
    expect(avoidChip('spicy')).not.toBeChecked();
  });

  it('shows stored tags ticked', async () => {
    await setup({ prefs: fakePrefs(withPrefs({ avoidTags: ['fried', 'red-meat'] })) });
    await ready();
    expect(avoidChip('fried')).toBeChecked();
    expect(avoidChip('red-meat')).toBeChecked();
    expect(avoidChip('raw')).not.toBeChecked();
  });
});

describe('Pequeno-almoço e lanches (AC10)', () => {
  it("none stored shows 030b's default ticked", async () => {
    await setup();
    await ready();
    expect(
      region('slots')
        .getAllByRole('checkbox')
        .map((c) => c.closest('label')?.textContent),
    ).toEqual(CHOOSABLE_SLOTS.map((s) => t(SLOT_LABEL[s])));
    expect(slotChip('breakfast')).toBeChecked();
    expect(slotChip('afternoonSnack')).toBeChecked();
    expect(slotChip('midMorning')).not.toBeChecked();
    expect(slotChip('supper')).not.toBeChecked();
  });

  it('a change sends setPersonalSlots with the whole list in canonical order', async () => {
    const prefs = fakePrefs();
    const user = userEvent.setup();
    await setup({ prefs });
    await ready();
    await user.click(slotChip('supper'));
    await waitFor(() => {
      expect(prefs.ops).toHaveBeenCalledWith([
        { op: 'setPersonalSlots', slots: ['breakfast', 'afternoonSnack', 'supper'] },
      ]);
    });
    await region('slots').findByText(t('screens.prefs.status.saved'));
    await user.click(slotChip('breakfast'));
    await waitFor(() => {
      expect(prefs.state.prefs.personalSlots).toEqual(['afternoonSnack', 'supper']);
    });
    expect(slotChip('breakfast')).not.toBeChecked();
  });

  it('unticking every chip stores an empty list, never back to the default', async () => {
    const prefs = fakePrefs(withPrefs({ personalSlots: ['supper'] }));
    const user = userEvent.setup();
    await setup({ prefs });
    await ready();
    await user.click(slotChip('supper'));
    await waitFor(() => {
      expect(prefs.state.prefs.personalSlots).toEqual([]);
    });
    for (const s of CHOOSABLE_SLOTS) expect(slotChip(s)).not.toBeChecked();
  });

  it('with an active plan the chips are replaced by an info line', async () => {
    await setup({ prefs: fakePrefs(defaultFoodPrefs(), { planSlots: true }) });
    await ready();
    expect(region('slots').queryAllByRole('checkbox')).toEqual([]);
    expect(region('slots').getByText(t('screens.prefs.slots.plan'))).toBeVisible();
  });
});

describe('write states', () => {
  it('offline sends nothing and warns', async () => {
    const prefs = fakePrefs();
    const user = userEvent.setup();
    await setup({ prefs });
    await ready();
    onlineManager.setOnline(false);
    await user.click(avoidChip('raw'));
    expect(await region('avoid').findByText(t('screens.prefs.status.offline'))).toBeVisible();
    expect(prefs.ops).not.toHaveBeenCalled();
    expect(avoidChip('raw')).not.toBeChecked();
  });

  it('a 409 shows the conflict message as an error and refetches', async () => {
    const prefs = fakePrefs();
    prefs.ops.mockResolvedValueOnce({
      ok: false,
      error: { status: 409, code: 'PREFS_CONFLICT' },
    });
    const user = userEvent.setup();
    await setup({ prefs });
    await ready();
    const gets = prefs.get.mock.calls.length;
    await user.click(avoidChip('soup'));
    const alert = await waitFor(() => {
      const a = region('avoid').getByRole('alert');
      expect(a).toHaveTextContent(t('screens.prefs.status.conflict'));
      return a;
    });
    expect(alert).toBeVisible();
    await waitFor(() => {
      expect(prefs.get.mock.calls.length).toBeGreaterThan(gets);
    });
    expect(avoidChip('soup')).not.toBeChecked();
  });

  it('a lost response says the outcome is unconfirmed (warning, not an error)', async () => {
    const prefs = fakePrefs();
    prefs.ops.mockResolvedValueOnce({ ok: false, error: 'network' });
    const user = userEvent.setup();
    await setup({ prefs });
    await ready();
    await user.click(avoidChip('salad'));
    expect(await region('avoid').findByText(t('screens.prefs.status.unconfirmed'))).toBeVisible();
    expect(region('avoid').getByRole('alert')).toBeEmptyDOMElement();
  });

  it('writes are serialised: the second waits for the first', async () => {
    const prefs = fakePrefs();
    let release: () => void = () => undefined;
    const real = prefs.ops.getMockImplementation();
    prefs.ops.mockImplementationOnce(
      (ops) =>
        new Promise((resolve) => {
          release = () => {
            if (real) void real(ops).then(resolve);
          };
        }),
    );
    const user = userEvent.setup();
    await setup({ prefs });
    await ready();
    await user.click(avoidChip('spicy'));
    await user.click(slotChip('supper'));
    expect(prefs.ops).toHaveBeenCalledTimes(1);
    // The overlay shows both changes while they are pending.
    expect(avoidChip('spicy')).toBeChecked();
    expect(region('avoid').getByText(t('screens.prefs.status.saving'))).toBeVisible();
    release();
    await waitFor(() => {
      expect(prefs.ops).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(prefs.state.prefs.avoidTags).toEqual(['spicy']);
      expect(prefs.state.prefs.personalSlots).toEqual(['breakfast', 'afternoonSnack', 'supper']);
    });
  });
});

describe('replan notice (spec copy `replan`)', () => {
  it('appears in a section only after a successful change there', async () => {
    const user = userEvent.setup();
    await setup();
    await ready();
    expect(screen.queryByText(t('screens.prefs.replan'))).toBeNull();
    await user.click(avoidChip('spicy'));
    expect(await region('avoid').findByText(t('screens.prefs.replan'))).toBeVisible();
    expect(region('slots').queryByText(t('screens.prefs.replan'))).toBeNull();
    await user.click(slotChip('supper'));
    expect(await region('slots').findByText(t('screens.prefs.replan'))).toBeVisible();
  });

  it('does not appear after a refused write', async () => {
    const prefs = fakePrefs();
    prefs.ops.mockResolvedValue({ ok: false, error: { status: 400, code: 'PREFS_INVALID' } });
    const user = userEvent.setup();
    await setup({ prefs });
    await ready();
    await user.click(avoidChip('spicy'));
    expect(await region('avoid').findByText(t('screens.prefs.status.failed'))).toBeVisible();
    expect(screen.queryByText(t('screens.prefs.replan'))).toBeNull();
  });
});

describe('privacy and cache', () => {
  it('reads and writes only the own route; no person id is ever sent', async () => {
    const fetchSpy = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url) => {
      const body = { prefs: defaultFoodPrefs(), rev: 0, planSlots: false };
      return Promise.resolve(
        new Response(JSON.stringify(url.endsWith('/ops') ? { ...body, rev: 1 } : body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    const user = userEvent.setup();
    await setup({ prefs: createPrefsApi(fetchSpy) });
    await ready();
    await user.click(avoidChip('eggs'));
    await waitFor(() => {
      expect(fetchSpy.mock.calls.some(([u]) => u === '/api/me/food-prefs/ops')).toBe(true);
    });
    const urls = new Set(fetchSpy.mock.calls.map(([u]) => u));
    expect([...urls].sort()).toEqual(['/api/me/food-prefs', '/api/me/food-prefs/ops']);
    const post = fetchSpy.mock.calls.find(([u]) => u.endsWith('/ops'))?.[1];
    expect(JSON.parse(post?.body as string)).toEqual({
      ops: [{ op: 'setAvoidTag', tag: 'eggs', avoid: true }],
    });
  });

  it('the cache holds only prefs, rev and planSlots', async () => {
    const { queryClient } = await setup();
    await ready();
    expect(Object.keys(queryClient.getQueryData(prefsKey) ?? {}).sort()).toEqual([
      'planSlots',
      'prefs',
      'rev',
    ]);
  });

  it('has no axe violations', async () => {
    await setup();
    await ready();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000);

  it('has no axe violations with an active plan', async () => {
    await setup({ prefs: fakePrefs(defaultFoodPrefs(), { planSlots: true }) });
    await ready();
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  }, 15_000);

  it('an identity change drops the private prefs cache but keeps `me`', async () => {
    const { queryClient } = await setup();
    await ready();
    expect(queryClient.getQueryData(prefsKey)).toBeDefined();
    const other = { ...FAKE_ME, userId: `${FAKE_ME.userId}-other` };
    act(() => {
      queryClient.setQueryData(meKey, other);
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(prefsKey)).toBeUndefined();
    });
    expect(queryClient.getQueryData(meKey)).toEqual(other);
  });

  it("a write that lands after an identity change never reaches the new person's cache or screen", async () => {
    const marker = AVOIDABLE_TAGS.find((tag) => tag !== 'spicy');
    if (!marker) throw new Error('needs a second avoidable tag');
    const prefs = fakePrefs();
    let resolveOld: (r: PrefsOpsResult) => void = () => undefined;
    prefs.ops.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const user = userEvent.setup();
    const { queryClient } = await setup({ prefs });
    await ready();
    await user.click(avoidChip('spicy'));
    await waitFor(() => {
      expect(prefs.ops).toHaveBeenCalledTimes(1);
    });
    const getsBefore = prefs.get.mock.calls.length;
    act(() => {
      queryClient.setQueryData(meKey, { ...FAKE_ME, userId: `${FAKE_ME.userId}-other` });
    });
    // The new identity's own GET lands first.
    await waitFor(() => {
      expect(prefs.get.mock.calls.length).toBeGreaterThan(getsBefore);
      expect(queryClient.getQueryData(prefsKey)).toBeDefined();
    });
    await act(async () => {
      resolveOld({
        ok: true,
        ...parsePrefsWrite({ prefs: withPrefs({ avoidTags: [marker] }), rev: 99 }),
      });
      await Promise.resolve();
    });
    await ready();
    const cached = queryClient.getQueryData<StoredPrefs>(prefsKey);
    expect(cached?.prefs.avoidTags).not.toContain(marker);
    expect(cached?.rev).not.toBe(99);
    expect(avoidChip(marker)).not.toBeChecked();
  });
});
