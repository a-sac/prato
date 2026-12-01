/**
 * Auth adapter (spec 011b): the only place that knows the Better Auth client and `/api/me` shapes.
 * The router context carries an `AuthApi`, so tests pass a fake. The SPA never calls
 * `get-session` (its body carries the session token): `/api/me` is the session check, and 011a
 * applies the allowlist re-check there.
 */
import type { SignInError, SignUpError } from './errors.ts';

export interface Me {
  userId: string;
  name: string;
  email: string;
}

export type SignInResult = { ok: true } | { ok: false; error: SignInError };
export type SignUpResult = { ok: true } | { ok: false; error: SignUpError };
export type SignOutResult = { ok: true } | { ok: false; error: SignInError };

export interface AuthApi {
  getMe(): Promise<Me | null>;
  signIn(email: string, password: string): Promise<SignInResult>;
  /** 011d. The response body (user, token) is never read: the guard asks `/api/me`. */
  signUp(name: string, email: string, password: string): Promise<SignUpResult>;
  /** 011d. Ok only when the server revoked the session and cleared the cookie. */
  signOut(): Promise<SignOutResult>;
}

interface ClientError {
  status: number;
  code?: string | undefined;
  message?: string | undefined;
}
type ClientResult = Promise<{ data: unknown; error: ClientError | null }>;

/** The slice of the Better Auth client this adapter uses (structurally satisfied by it). */
export interface AuthClientLike {
  signIn: {
    email(args: { email: string; password: string }): ClientResult;
  };
  signUp: {
    email(args: { name: string; email: string; password: string }): ClientResult;
  };
  signOut(): ClientResult;
}

/** `{ ok }` or `{ status, code }` only: `message` is server text, never rendered or logged. */
async function call(run: () => ClientResult): Promise<SignInResult> {
  try {
    const { error } = await run();
    if (!error) return { ok: true };
    return { ok: false, error: { status: error.status, code: error.code } };
  } catch {
    return { ok: false, error: 'network' };
  }
}

/** `fetch` rejected: offline or the request never reached the server. The only retried error. */
export class NetworkError extends Error {
  constructor() {
    super('network');
    this.name = 'NetworkError';
  }
}

/** `/api/me` answered with something other than a session or 401. Carries no body text. */
export class MeError extends Error {
  constructor(readonly status: number) {
    super(`me ${String(status)}`);
    this.name = 'MeError';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Keeps `{ userId, name, email }` only; any other field (token, person, …) is dropped. */
export function pickMe(v: unknown): Me | null {
  if (!isRecord(v)) return null;
  const { userId, name, email } = v;
  if (typeof userId !== 'string' || userId === '') return null;
  if (typeof name !== 'string' || typeof email !== 'string') return null;
  return { userId, name, email };
}

export function parseMe(status: number, body: unknown): Me | null {
  if (status === 401) return null;
  if (status !== 200) throw new MeError(status);
  const user = isRecord(body) ? body.user : undefined;
  const me = isRecord(user)
    ? pickMe({ userId: user.id, name: user.name, email: user.email })
    : null;
  if (!me) throw new MeError(status);
  return me;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createAuthApi(
  client: AuthClientLike,
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): AuthApi {
  return {
    async getMe() {
      let res: Response;
      try {
        res = await fetchImpl('/api/me', {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new NetworkError();
      }
      if (res.status === 401) {
        // Drain the small body: an unread one keeps the request open (no network idle in Chrome).
        await res.text().catch(() => undefined);
        return null;
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new MeError(res.status);
      }
      return parseMe(res.status, body);
    },
    signIn(email, password) {
      return call(() => client.signIn.email({ email, password }));
    },
    signUp(name, email, password) {
      return call(() => client.signUp.email({ name, email, password }));
    },
    signOut() {
      return call(() => client.signOut());
    },
  };
}
