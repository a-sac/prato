import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '@/auth/api';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { createHouseholdApi } from '@/household/api';
import type { HouseholdApi, HouseholdView } from '@/household/api';
import { inviteDate } from '@/household/InvitePanel';
import { householdKey } from '@/household/query';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import {
  INVITE_EXPIRES,
  INVITE_URL,
  OWNER_ALONE,
  OWNER_FULL,
  PARTNER_VIEW,
  FAKE_SHARING,
  fakeHousehold,
} from '@/test/fake-household';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };
const PARTNER_ME: Me = {
  ...FAKE_ME,
  userId: 'u-b',
  name: 'Pessoa B',
  email: 'b@example.com',
  household: { id: 'h-1', name: 'Casa Teste', role: 'partner' },
};
const OPEN: HouseholdView = {
  ...OWNER_ALONE,
  invite: { email: 'e@example.com', expiresAt: INVITE_EXPIRES, status: 'open' },
};
const EXPIRED: HouseholdView = {
  ...OWNER_ALONE,
  invite: { email: 'e@example.com', expiresAt: INVITE_EXPIRES, status: 'expired' },
};

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  for (const k of ['share', 'clipboard'] as const) {
    if (Object.hasOwn(navigator, k)) Reflect.deleteProperty(navigator, k);
  }
});

async function setup({
  household = fakeHousehold(),
  me = FAKE_ME,
  path = '/eu/casa',
}: { household?: HouseholdApi; me?: Me; path?: string } = {}) {
  const queryClient = createQueryClient();
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(me), household });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return { router, queryClient };
}

/** Waits for the household data (the members list) to render. */
const loaded = () => screen.findByRole('list', { name: t('screens.household.home.members') });
const panel = () =>
  screen.queryByRole('heading', { level: 2, name: t('screens.household.invite.title') });
const emailInput = () => screen.getByLabelText(t('screens.household.invite.email'));
const linkInput = () => screen.getByLabelText(t('screens.household.invite.link'));
const btn = (key: Parameters<typeof t>[0]) => screen.getByRole('button', { name: t(key) });
/** The lazily loaded dialog trigger (the Suspense fallback is `aria-disabled`). */
const cancelTrigger = () =>
  waitFor(
    () => {
      const b = btn('screens.household.invite.cancel');
      expect(b).not.toHaveAttribute('aria-disabled');
      return b;
    },
    { timeout: 5000 },
  );
const axeClean = async () => {
  expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
};

describe('Eu → Casa route (012e AC9)', () => {
  it('a ≥ 44 px "Casa" row in Eu opens /eu/casa; Eu stays the current tab; back link "Eu"', async () => {
    const { router } = await setup({ path: '/eu' });
    const row = screen.getByRole('link', { name: t('screens.household.home.title') });
    expect(row).toHaveClass('min-h-11');
    await userEvent.click(row);
    await screen.findByRole('heading', { level: 1, name: t('screens.household.home.title') });
    expect(router.state.location.pathname).toBe('/eu/casa');
    const nav = screen.getByRole('navigation');
    expect(within(nav).getByRole('link', { name: t('nav.me') })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const back = within(screen.getByRole('main')).getByRole('link', {
      name: t('screens.household.home.back'),
    });
    expect(back).toHaveAttribute('href', '/eu');
    expect(back).toHaveClass('min-h-11');
    await loaded();
    await axeClean();
  });

  it('a skeleton only after ~300 ms, then the data', async () => {
    let resolve: (v: HouseholdView) => void = () => undefined;
    const household = fakeHousehold(
      { ok: true },
      () => new Promise<HouseholdView>((r) => (resolve = r)),
    );
    await setup({ household });
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    await screen.findByText(t('states.loading'), {}, { timeout: 1500 });
    resolve(structuredClone(OWNER_ALONE));
    await loaded();
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    expect(household.get).toHaveBeenCalledTimes(1);
  });

  it('a failed load shows ErrorState; "Tentar outra vez" refetches', async () => {
    let fail = true;
    const household = fakeHousehold({ ok: true }, () =>
      fail ? Promise.reject(new Error('x')) : Promise.resolve(structuredClone(OWNER_ALONE)),
    );
    await setup({ household });
    const retry = await screen.findByRole(
      'button',
      { name: t('states.error.retry') },
      { timeout: 4000 },
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(t('states.error.title'));
    await axeClean();
    fail = false;
    await userEvent.click(retry);
    await loaded();
  });

  it('offline cold start with nothing cached shows ErrorState, not an endless skeleton; retry works', async () => {
    // createQueryClient seeds onlineManager from navigator.onLine.
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    let fail = true;
    const household = fakeHousehold({ ok: true }, () =>
      fail
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(structuredClone(OWNER_ALONE)),
    );
    await setup({ household });
    const retry = await screen.findByRole(
      'button',
      { name: t('states.error.retry') },
      { timeout: 4000 },
    );
    expect(onlineManager.isOnline()).toBe(false);
    expect(household.get).toHaveBeenCalled();
    onlineManager.setOnline(true);
    fail = false;
    await userEvent.click(retry);
    await loaded();
  });
});

describe('members (012e AC10, P2)', () => {
  it('names, "(tu)" for self, "Gere a casa" for the owner; "A tua casa" without a name', async () => {
    await setup({ household: fakeHousehold({ ok: true }, OWNER_FULL) });
    const list = await loaded();
    const items = within(list).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(`Pessoa A ${t('screens.household.home.self')}`);
    expect(items[0]).toHaveTextContent(t('screens.household.home.owner'));
    expect(items[1]).toHaveTextContent('Pessoa B');
    expect(items[1]).not.toHaveTextContent(t('screens.household.home.self'));
    expect(items[1]).not.toHaveTextContent(t('screens.household.home.owner'));
    expect(screen.getByRole('heading', { level: 2, name: 'Casa Teste' })).toBeInTheDocument();
    cleanup();
    await setup();
    await loaded();
    expect(
      screen.getByRole('heading', { level: 2, name: t('screens.household.home.unnamed') }),
    ).toBeInTheDocument();
  });

  it('a long name wraps, never truncated', async () => {
    const long = 'Pessoa'.repeat(30);
    const view = structuredClone(OWNER_FULL);
    if (view.members[1]) view.members[1].displayName = long;
    await setup({ household: fakeHousehold({ ok: true }, view) });
    await loaded();
    const name = screen.getByText(long);
    expect(name.className).toContain('[overflow-wrap:anywhere]');
    expect(name.className).not.toMatch(/truncate|ellipsis/);
  });

  it('an API that adds email, userId or unknown keys: none is rendered or kept in the cache', async () => {
    const body = {
      household: { id: 'h-1', name: 'Casa Teste', secret: 'x' },
      members: [
        {
          id: 'p-a',
          displayName: 'Pessoa A',
          role: 'owner',
          isSelf: false,
          email: 'a@example.com',
          userId: 'u-a',
          sharing: OWNER_FULL.members[0]?.sharing,
        },
        {
          id: 'p-b',
          displayName: 'Pessoa B',
          role: 'partner',
          isSelf: true,
          email: 'b@example.com',
          userId: 'u-b',
          sharing: OWNER_FULL.members[0]?.sharing,
        },
      ],
      invite: null,
      token: 'leak',
    };
    const household = createHouseholdApi(() =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const { queryClient } = await setup({ household, me: PARTNER_ME });
    await loaded();
    const cached = JSON.stringify(queryClient.getQueryData(householdKey));
    for (const leak of ['a@example.com', 'b@example.com', 'u-a', 'u-b', 'leak', 'secret']) {
      expect(document.body.textContent).not.toContain(leak);
      expect(cached).not.toContain(leak);
    }
  });
});

describe('roles (012e AC11, AC15, P3)', () => {
  it('partner: no invite panel, no rename field, no control acting on the other member', async () => {
    await setup({ household: fakeHousehold({ ok: true }, PARTNER_VIEW), me: PARTNER_ME });
    await loaded();
    expect(panel()).toBeNull();
    expect(screen.queryByLabelText(t('screens.household.invite.email'))).toBeNull();
    expect(screen.queryByLabelText(t('screens.household.rename.label'))).toBeNull();
    expect(screen.queryByRole('form')).toBeNull();
    const main = screen.getByRole('main');
    expect(within(main).queryAllByRole('textbox')).toEqual([]);
    expect(within(main).queryAllByRole('button')).toEqual([]);
    expect(screen.getByRole('heading', { level: 2, name: 'Casa Teste' })).toBeInTheDocument();
    await axeClean();
  });

  it('owner of a full household: no invite panel, rename still there', async () => {
    await setup({ household: fakeHousehold({ ok: true }, OWNER_FULL) });
    await loaded();
    expect(panel()).toBeNull();
    expect(screen.getByLabelText(t('screens.household.rename.label'))).toBeInTheDocument();
    await axeClean();
  });

  it('a view without an own row fails closed: no owner controls', async () => {
    const view: HouseholdView = {
      ...OWNER_ALONE,
      members: OWNER_ALONE.members.map((m) => ({ ...m, isSelf: false })),
    };
    await setup({ household: fakeHousehold({ ok: true }, view) });
    await loaded();
    expect(panel()).toBeNull();
    expect(screen.queryByLabelText(t('screens.household.rename.label'))).toBeNull();
  });
});

describe('invite panel (012e AC11, AC12)', () => {
  it('(a) none: email field attributes and "Criar ligação"; axe clean', async () => {
    await setup();
    await loaded();
    expect(panel()).toBeInTheDocument();
    const input = emailInput();
    expect(input).toHaveAttribute('type', 'email');
    expect(input).toHaveAttribute('inputmode', 'email');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(btn('screens.household.invite.create')).toBeInTheDocument();
    await axeClean();
  });

  it('(b) created: link shown once in a read-only field, focused; never in the Query cache', async () => {
    const household = fakeHousehold();
    const { queryClient } = await setup({ household });
    await loaded();
    await userEvent.type(emailInput(), 'e@example.com');
    await userEvent.click(btn('screens.household.invite.create'));
    await waitFor(() => {
      expect(linkInput()).toHaveValue(INVITE_URL);
    });
    expect(household.createInvite).toHaveBeenCalledExactlyOnceWith('e@example.com');
    expect(linkInput()).toHaveAttribute('readonly');
    expect(linkInput()).toHaveFocus();
    expect(
      screen.getByText(
        t('screens.household.invite.validUntil', { date: inviteDate(INVITE_EXPIRES) }),
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(t('screens.household.invite.onceHint'))).toBeInTheDocument();
    expect(btn('screens.household.invite.copy')).toBeInTheDocument();
    // No `navigator.share` in jsdom: no "Partilhar".
    expect(screen.queryByRole('button', { name: t('screens.household.invite.share') })).toBeNull();
    const token = INVITE_URL.split('#')[1] ?? '';
    for (const q of queryClient.getQueryCache().getAll()) {
      expect(JSON.stringify(q.state.data)).not.toContain(token);
    }
    expect(JSON.stringify(sessionStorage)).not.toContain(token);
    expect(JSON.stringify(localStorage)).not.toContain(token);
    await axeClean();
  });

  it('the date is pt-PT in Europe/Lisbon', () => {
    expect(inviteDate('2026-07-01T23:30:00.000Z')).toMatch(/2 de julho de 2026.*00:30/);
    expect(inviteDate('nope')).toBe('');
  });

  it('(c) open after a reload: who and until when; new link and cancel; axe clean', async () => {
    const household = fakeHousehold({ ok: true }, OPEN);
    await setup({ household });
    await loaded();
    expect(
      screen.getByText(
        t('screens.household.invite.open', {
          email: 'e@example.com',
          date: inviteDate(INVITE_EXPIRES),
        }),
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(t('screens.household.invite.email'))).toBeNull();
    await cancelTrigger();
    await axeClean();
    await userEvent.click(btn('screens.household.invite.newLink'));
    await waitFor(() => {
      expect(linkInput()).toHaveValue(INVITE_URL);
    });
    expect(household.createInvite).toHaveBeenCalledExactlyOnceWith('e@example.com');
  });

  it('(d) expired: "expirou" + "Criar nova ligação"; no cancel; axe clean', async () => {
    await setup({ household: fakeHousehold({ ok: true }, EXPIRED) });
    await loaded();
    expect(
      screen.getByText(t('screens.household.invite.expired', { email: 'e@example.com' })),
    ).toBeInTheDocument();
    expect(btn('screens.household.invite.newLink')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t('screens.household.invite.cancel') })).toBeNull();
    await axeClean();
  });

  it('a second tap while creating is ignored', async () => {
    const household = fakeHousehold();
    household.createInvite.mockImplementation(() => new Promise(() => undefined));
    await setup({ household });
    await loaded();
    await userEvent.type(emailInput(), 'e@example.com');
    const create = btn('screens.household.invite.create');
    await userEvent.click(create);
    await userEvent.click(
      screen.getByRole('button', { name: t('screens.household.invite.creating') }),
    );
    expect(household.createInvite).toHaveBeenCalledTimes(1);
  });

  async function created() {
    const user = userEvent.setup();
    await setup();
    await loaded();
    await user.type(emailInput(), 'e@example.com');
    await user.click(btn('screens.household.invite.create'));
    await waitFor(() => {
      expect(linkInput()).toHaveValue(INVITE_URL);
    });
    return user;
  }

  it('copy → "Ligação copiada."', async () => {
    const user = await created();
    const writeText = vi.fn<(s: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(btn('screens.household.invite.copy'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(INVITE_URL);
    const status = await screen.findByText(t('screens.household.invite.copied'));
    expect(status.closest('[role]')).toHaveAttribute('role', 'status');
  });

  it('copy rejected → the link is selected and a warning explains', async () => {
    const user = await created();
    const writeText = vi.fn(() => Promise.reject(new Error('denied')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(btn('screens.household.invite.copy'));
    const warning = await screen.findByText(t('screens.household.invite.copyFailed'));
    expect(warning.closest('[role]')).toHaveAttribute('role', 'status');
    expect(warning.closest('[data-tone]')).toHaveAttribute('data-tone', 'warning');
    const input = linkInput() as HTMLInputElement;
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(INVITE_URL.length);
  });

  it('share: exact payload with no name or email; AbortError is silent; other errors copy', async () => {
    const share = vi.fn<(d: ShareData) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    const user = await created();
    const writeText = vi.fn<(s: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    // Native button: `outline-none` would hide the global :focus-visible ring (React Aria-only class).
    expect(btn('screens.household.invite.share').className).not.toMatch(/\boutline-none\b/);
    await user.click(btn('screens.household.invite.share'));
    expect(share).toHaveBeenCalledExactlyOnceWith({
      title: t('screens.household.invite.shareTitle'),
      text: t('screens.household.invite.shareText'),
      url: INVITE_URL,
    });
    const payload = JSON.stringify(share.mock.calls[0]);
    for (const leak of ['Pessoa', '@example.com']) expect(payload).not.toContain(leak);

    share.mockImplementationOnce(() => Promise.reject(new DOMException('x', 'AbortError')));
    await user.click(btn('screens.household.invite.share'));
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByText(t('screens.household.invite.copied'))).toBeNull();

    share.mockImplementationOnce(() => Promise.reject(new DOMException('x', 'NotAllowedError')));
    await user.click(btn('screens.household.invite.share'));
    await screen.findByText(t('screens.household.invite.copied'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(INVITE_URL);
  });
});

describe('cancel invite (012e AC13)', () => {
  it('Manter convite has the initial focus; Escape keeps it and focus returns to the trigger', async () => {
    const household = fakeHousehold({ ok: true }, OPEN);
    await setup({ household });
    await loaded();
    const trigger = await cancelTrigger();
    await userEvent.click(trigger);
    const dialog = await screen.findByRole('alertdialog', {
      name: t('screens.household.invite.dialog.title'),
    });
    expect(dialog).toHaveAccessibleDescription(t('screens.household.invite.dialog.body'));
    expect(
      within(dialog).getByRole('button', { name: t('screens.household.invite.dialog.keep') }),
    ).toHaveFocus();
    expect((await axe.run(dialog, axeOpts)).violations).toEqual([]);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
    expect(household.revokeInvite).not.toHaveBeenCalled();
  });

  it('confirm → DELETE → "Convite cancelado." and state (a) with focus on the email field', async () => {
    let view = OPEN;
    const household = fakeHousehold({ ok: true }, () => Promise.resolve(structuredClone(view)));
    household.revokeInvite.mockImplementation(() => {
      view = OWNER_ALONE;
      return Promise.resolve({ ok: true });
    });
    await setup({ household });
    await loaded();
    await userEvent.click(await cancelTrigger());
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: t('screens.household.invite.dialog.confirm') }),
    );
    await screen.findByText(t('screens.household.invite.cancelled'));
    expect(household.revokeInvite).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(emailInput()).toHaveFocus();
    });
    expect(screen.queryByText(/e@example\.com/)).toBeNull();
  });

  it('a failed DELETE keeps state (c) with a danger notice', async () => {
    const household = fakeHousehold({ ok: true }, OPEN);
    household.revokeInvite.mockResolvedValue({ ok: false, error: 'network' });
    await setup({ household });
    await loaded();
    await userEvent.click(await cancelTrigger());
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: t('screens.household.invite.dialog.confirm') }),
    );
    const alert = await screen.findByText(t('screens.household.invite.cancelFailed'));
    expect(alert.closest('[role]')).toHaveAttribute('role', 'alert');
    expect(btn('screens.household.invite.cancel')).toBeInTheDocument();
  });
});

describe('invite errors (012e AC14)', () => {
  it.each([
    ['INVITE_EMAIL_INVALID', 'screens.household.invite.errors.emailInvalid'],
    ['INVITE_EMAIL_SELF', 'screens.household.invite.errors.emailSelf'],
    ['INVITE_EMAIL_NOT_ALLOWED', 'screens.household.invite.errors.emailNotAllowed'],
  ] as const)('%s: field error, aria-describedby, focus; the email is kept', async (code, key) => {
    const household = fakeHousehold();
    household.createInvite.mockResolvedValue({ ok: false, error: { status: 400, code } });
    await setup({ household });
    await loaded();
    await userEvent.type(emailInput(), 'x@example.com');
    await userEvent.click(btn('screens.household.invite.create'));
    await waitFor(() => {
      expect(emailInput()).toHaveFocus();
    });
    expect(emailInput()).toHaveAttribute('aria-invalid', 'true');
    expect(emailInput()).toHaveAccessibleDescription(t(key));
    expect(emailInput()).toHaveValue('x@example.com');
    expect(document.body.textContent).not.toContain(code);
    await axeClean();
  });

  it.each([
    ['HOUSEHOLD_FULL', 409, 'screens.household.invite.errors.full', OWNER_FULL],
    ['FORBIDDEN_ROLE', 403, 'screens.household.invite.errors.forbidden', PARTNER_VIEW],
  ] as const)(
    '%s: danger notice survives the refetch that removes the panel',
    async (code, status, key, after) => {
      // The real post-refetch state: the panel no longer applies.
      let calls = 0;
      const household = fakeHousehold({ ok: true }, () =>
        Promise.resolve(structuredClone(calls++ === 0 ? OWNER_ALONE : after)),
      );
      household.createInvite.mockResolvedValue({ ok: false, error: { status, code } });
      await setup({ household });
      await loaded();
      await userEvent.type(emailInput(), 'e@example.com');
      await userEvent.click(btn('screens.household.invite.create'));
      await waitFor(() => {
        expect(household.get).toHaveBeenCalledTimes(2);
      });
      await waitFor(() => {
        expect(panel()).toBeNull();
      });
      const notice = screen.getByText(t(key));
      expect(notice.closest('[role]')).toHaveAttribute('role', 'alert');
      expect(notice).toBeVisible();
    },
  );

  it.each([
    ['network', 'network' as const],
    ['5xx', { status: 503, code: undefined }],
    ['unknown code', { status: 400, code: 'SOMETHING_NEW' }],
  ])('%s: the generic failure, never a raw code', async (_, error) => {
    const household = fakeHousehold();
    household.createInvite.mockResolvedValue({ ok: false, error });
    await setup({ household });
    await loaded();
    await userEvent.type(emailInput(), 'e@example.com');
    await userEvent.click(btn('screens.household.invite.create'));
    await screen.findByText(t('screens.household.invite.errors.failed'));
    expect(document.body.textContent).not.toContain('SOMETHING_NEW');
    expect(emailInput()).toHaveValue('e@example.com');
  });

  it('offline: no request, the generic failure', async () => {
    const household = fakeHousehold();
    await setup({ household });
    await loaded();
    onlineManager.setOnline(false);
    await userEvent.type(emailInput(), 'e@example.com');
    await userEvent.click(btn('screens.household.invite.create'));
    await screen.findByText(t('screens.household.invite.errors.failed'));
    expect(household.createInvite).not.toHaveBeenCalled();
  });
});

describe('rename (012e AC15)', () => {
  const nameInput = () => screen.getByLabelText(t('screens.household.rename.label'));

  it('prefilled; success → "Nome guardado.", household and me updated', async () => {
    const household = fakeHousehold({ ok: true }, OWNER_FULL);
    const { queryClient } = await setup({ household });
    await loaded();
    expect(nameInput()).toHaveValue('Casa Teste');
    await userEvent.clear(nameInput());
    await userEvent.type(nameInput(), 'Casa Nova');
    await userEvent.click(btn('screens.household.rename.save'));
    const status = await screen.findByText(t('screens.household.rename.saved'));
    expect(status.closest('[role]')).toHaveAttribute('role', 'status');
    expect(household.rename).toHaveBeenCalledExactlyOnceWith('Casa Nova');
    expect(screen.getByRole('heading', { level: 2, name: 'Casa Nova' })).toBeInTheDocument();
    expect(queryClient.getQueryData<Me>(meKey)?.household?.name).toBe('Casa Nova');
    await axeClean();
  });

  it('blank saves null → "A tua casa"', async () => {
    const household = fakeHousehold({ ok: true }, OWNER_FULL);
    await setup({ household });
    await loaded();
    await userEvent.clear(nameInput());
    await userEvent.type(nameInput(), '   ');
    await userEvent.click(btn('screens.household.rename.save'));
    await screen.findByText(t('screens.household.rename.saved'));
    expect(household.rename).toHaveBeenCalledExactlyOnceWith(null);
    expect(
      screen.getByRole('heading', { level: 2, name: t('screens.household.home.unnamed') }),
    ).toBeInTheDocument();
  });

  it('INVALID_HOUSEHOLD_NAME: field error with focus; the name is kept', async () => {
    const household = fakeHousehold({ ok: true }, OWNER_FULL);
    household.rename.mockResolvedValue({
      ok: false,
      error: { status: 400, code: 'INVALID_HOUSEHOLD_NAME' },
    });
    await setup({ household });
    await loaded();
    await userEvent.clear(nameInput());
    await userEvent.type(nameInput(), 'x'.repeat(81));
    await userEvent.click(btn('screens.household.rename.save'));
    await waitFor(() => {
      expect(nameInput()).toHaveFocus();
    });
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput()).toHaveAccessibleDescription(
      `${t('screens.household.rename.errors.nameTooLong')} ${t('screens.household.rename.hint')}`,
    );
    expect(nameInput()).toHaveValue('x'.repeat(81));
    await axeClean();
  });

  it('a network failure: danger notice, the name is kept', async () => {
    const household = fakeHousehold({ ok: true }, OWNER_FULL);
    household.rename.mockResolvedValue({ ok: false, error: 'network' });
    await setup({ household });
    await loaded();
    await userEvent.type(nameInput(), '!');
    await userEvent.click(btn('screens.household.rename.save'));
    const alert = await screen.findByText(t('screens.household.rename.errors.failed'));
    expect(alert.closest('[role]')).toHaveAttribute('role', 'alert');
    expect(nameInput()).toHaveValue('Casa Teste!');
  });

  it('FORBIDDEN_ROLE: the danger notice survives the refetch that removes the field', async () => {
    let calls = 0;
    const household = fakeHousehold({ ok: true }, () =>
      Promise.resolve(structuredClone(calls++ === 0 ? OWNER_FULL : PARTNER_VIEW)),
    );
    household.rename.mockResolvedValue({
      ok: false,
      error: { status: 403, code: 'FORBIDDEN_ROLE' },
    });
    await setup({ household });
    await loaded();
    await userEvent.type(nameInput(), '!');
    await userEvent.click(btn('screens.household.rename.save'));
    await waitFor(() => {
      expect(screen.queryByLabelText(t('screens.household.rename.label'))).toBeNull();
    });
    const alert = screen.getByText(t('screens.household.rename.errors.failed'));
    expect(alert.closest('[role]')).toHaveAttribute('role', 'alert');
    expect(alert).toBeVisible();
  });
});

describe('identity change (011b AC3)', () => {
  it('a different user on the same device: nothing of the previous household is kept', async () => {
    const OTHER_ME: Me = {
      ...FAKE_ME,
      userId: 'u-z',
      name: 'Pessoa Z',
      email: 'z@example.com',
      household: { id: 'h-9', name: 'Outra Casa', role: 'owner' },
    };
    const OTHER_VIEW: HouseholdView = {
      household: { id: 'h-9', name: 'Outra Casa' },
      members: [
        { id: 'p-z', displayName: 'Pessoa Z', role: 'owner', isSelf: true, sharing: FAKE_SHARING },
      ],
      invite: null,
    };
    let who: Me = FAKE_ME;
    const auth = fakeAuth(() => Promise.resolve(who));
    const household = fakeHousehold({ ok: true }, () =>
      Promise.resolve(structuredClone(who === FAKE_ME ? OPEN : OTHER_VIEW)),
    );
    const queryClient = createQueryClient();
    const history = createMemoryHistory({ initialEntries: ['/hoje', '/eu/casa'] });
    const router = createAppRouter({ history, queryClient, auth, household });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await loaded();
    await userEvent.click(btn('screens.household.invite.newLink'));
    await waitFor(() => {
      expect(linkInput()).toHaveValue(INVITE_URL);
    });
    expect(screen.getByText('Pessoa A')).toBeInTheDocument();

    who = OTHER_ME;
    household.get.mockClear();
    await queryClient.invalidateQueries({ queryKey: meKey });
    await screen.findByRole('heading', { level: 2, name: 'Outra Casa' });
    expect(screen.queryByText('Pessoa A')).toBeNull();
    expect(screen.queryByLabelText(t('screens.household.invite.link'))).toBeNull();
    expect(document.body.textContent).not.toContain('e@example.com');
    expect(document.body.textContent).not.toContain(INVITE_URL);
    expect(screen.getByText('Pessoa Z')).toBeInTheDocument();
    expect(household.get).toHaveBeenCalled();
  });
});
