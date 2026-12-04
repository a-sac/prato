import { DEFAULT_SHARING } from '@prato/domain';
import { vi } from 'vitest';
import type { HouseholdApi, HouseholdResult, HouseholdView } from '@/household/api';

/** Synthetic household views for component tests (never real data). */
export const FAKE_SHARING = { ...DEFAULT_SHARING };

export const OWNER_ALONE: HouseholdView = {
  household: { id: 'h-1', name: null },
  members: [
    { id: 'p-a', displayName: 'Pessoa A', role: 'owner', isSelf: true, sharing: FAKE_SHARING },
  ],
  invite: null,
};

export const OWNER_FULL: HouseholdView = {
  household: { id: 'h-1', name: 'Casa Teste' },
  members: [
    { id: 'p-a', displayName: 'Pessoa A', role: 'owner', isSelf: true, sharing: FAKE_SHARING },
    { id: 'p-b', displayName: 'Pessoa B', role: 'partner', isSelf: false, sharing: FAKE_SHARING },
  ],
  invite: null,
};

export const PARTNER_VIEW: HouseholdView = {
  ...OWNER_FULL,
  members: [
    { id: 'p-a', displayName: 'Pessoa A', role: 'owner', isSelf: false, sharing: FAKE_SHARING },
    { id: 'p-b', displayName: 'Pessoa B', role: 'partner', isSelf: true, sharing: FAKE_SHARING },
  ],
};

export const INVITE_URL =
  'https://prato.example/convite#abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN_-0';
export const INVITE_EXPIRES = '2026-12-06T14:30:00.000Z';

/** Fake `HouseholdApi` for component tests; every call succeeds unless overridden. */
export function fakeHousehold(
  result: HouseholdResult = { ok: true },
  view: HouseholdView | (() => Promise<HouseholdView>) = OWNER_ALONE,
) {
  const get = vi.fn<HouseholdApi['get']>(
    typeof view === 'function' ? view : () => Promise.resolve(structuredClone(view)),
  );
  const create = vi.fn<HouseholdApi['create']>(() => Promise.resolve(result));
  const acceptInvite = vi.fn<HouseholdApi['acceptInvite']>(() => Promise.resolve(result));
  const createInvite = vi.fn<HouseholdApi['createInvite']>(() =>
    Promise.resolve({ ok: true, url: INVITE_URL, expiresAt: INVITE_EXPIRES }),
  );
  const revokeInvite = vi.fn<HouseholdApi['revokeInvite']>(() => Promise.resolve({ ok: true }));
  const rename = vi.fn<HouseholdApi['rename']>((name) =>
    Promise.resolve({ ok: true, household: { id: 'h-1', name } }),
  );
  const setSharing = vi.fn<HouseholdApi['setSharing']>((patch) =>
    Promise.resolve({ ok: true, sharing: { ...FAKE_SHARING, ...patch } }),
  );
  return {
    get,
    create,
    acceptInvite,
    createInvite,
    revokeInvite,
    rename,
    setSharing,
  } satisfies HouseholdApi;
}
