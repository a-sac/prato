import { vi } from 'vitest';
import type { HouseholdApi, HouseholdResult } from '@/household/api';

/** Fake `HouseholdApi` for component tests; every call succeeds unless overridden. */
export function fakeHousehold(result: HouseholdResult = { ok: true }) {
  const create = vi.fn<HouseholdApi['create']>(() => Promise.resolve(result));
  const acceptInvite = vi.fn<HouseholdApi['acceptInvite']>(() => Promise.resolve(result));
  return { create, acceptInvite } satisfies HouseholdApi;
}
