import { vi } from 'vitest';
import type { AuthApi, Me, AuthResult } from '@/auth/api';

/** Synthetic member for component tests (never real data). */
export const FAKE_HOUSEHOLD = { id: 'h-1', name: null, role: 'owner' } as const;
export const FAKE_ME: Me = {
  userId: 'u-a',
  name: 'Pessoa A',
  email: 'a@example.com',
  household: FAKE_HOUSEHOLD,
};
/** Signed in, no household yet (012c). */
export const FAKE_ME_NO_HOUSEHOLD: Me = { ...FAKE_ME, household: null };

export function fakeAuth(
  me: Me | null | (() => Promise<Me | null>) = FAKE_ME,
  signInResult: AuthResult = { ok: true },
) {
  const getMe = vi.fn<AuthApi['getMe']>(typeof me === 'function' ? me : () => Promise.resolve(me));
  const signIn = vi.fn<AuthApi['signIn']>(() => Promise.resolve(signInResult));
  const signUp = vi.fn<AuthApi['signUp']>(() => Promise.resolve({ ok: true }));
  const signOut = vi.fn<AuthApi['signOut']>(() => Promise.resolve({ ok: true }));
  return { getMe, signIn, signUp, signOut } satisfies AuthApi;
}
