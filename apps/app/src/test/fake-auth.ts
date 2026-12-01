import { vi } from 'vitest';
import type { AuthApi, Me, SignInResult } from '@/auth/api';

/** Synthetic member for component tests (never real data). */
export const FAKE_ME: Me = { userId: 'u-a', name: 'Pessoa A', email: 'a@example.com' };

export function fakeAuth(
  me: Me | null | (() => Promise<Me | null>) = FAKE_ME,
  signInResult: SignInResult = { ok: true },
) {
  const getMe = vi.fn<AuthApi['getMe']>(typeof me === 'function' ? me : () => Promise.resolve(me));
  const signIn = vi.fn<AuthApi['signIn']>(() => Promise.resolve(signInResult));
  return { getMe, signIn } satisfies AuthApi;
}
