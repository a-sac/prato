import { vi } from 'vitest';
import type { AuthApi, ConsentInfo, ConsentInfoResult, Me, AuthResult } from '@/auth/api';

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

/** Synthetic consent info for claude.ai's client (013a). */
export const FAKE_CONSENT: ConsentInfo = {
  client: 'claude',
  redirectHost: 'claude.ai',
  loopback: false,
};
export const FAKE_CALLBACK =
  'https://claude.ai/api/mcp/auth_callback?code=c0de&state=estado-1&iss=https%3A%2F%2Fprato.example%2Fapi%2Fauth';

export function fakeAuth(
  me: Me | null | (() => Promise<Me | null>) = FAKE_ME,
  signInResult: AuthResult = { ok: true },
) {
  const getMe = vi.fn<AuthApi['getMe']>(typeof me === 'function' ? me : () => Promise.resolve(me));
  const signIn = vi.fn<AuthApi['signIn']>(() => Promise.resolve(signInResult));
  const signUp = vi.fn<AuthApi['signUp']>(() => Promise.resolve({ ok: true }));
  const signOut = vi.fn<AuthApi['signOut']>(() => Promise.resolve({ ok: true }));
  const consentInfo = vi.fn<AuthApi['consentInfo']>(() =>
    Promise.resolve({ kind: 'ok', info: FAKE_CONSENT } satisfies ConsentInfoResult),
  );
  const consent = vi.fn<AuthApi['consent']>(() =>
    Promise.resolve({ ok: true, redirect: FAKE_CALLBACK }),
  );
  return { getMe, signIn, signUp, signOut, consentInfo, consent } satisfies AuthApi;
}
