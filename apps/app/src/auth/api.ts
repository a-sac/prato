/**
 * Auth adapter (spec 011b): the only place that knows the Better Auth client and `/api/me` shapes.
 * The router context carries an `AuthApi`, so tests pass a fake. The SPA never calls
 * `get-session` (its body carries the session token): `/api/me` is the session check, and 011a
 * applies the allowlist re-check there.
 */
import type { SignInError } from './errors.ts';

export type HouseholdRole = 'owner' | 'partner';

/** The caller's household as `/api/me` reports it (spec 012c, AC1); `null` before onboarding. */
export interface MeHousehold {
  id: string;
  name: string | null;
  role: HouseholdRole;
}

export interface Me {
  userId: string;
  name: string;
  email: string;
  household: MeHousehold | null;
}

/**
 * `redirect` (013a): where the server continues an OAuth authorization after sign-in (the consent
 * page), or where consent sends the browser (the client's callback). Absent otherwise.
 */
export type AuthResult = { ok: true; redirect?: string } | { ok: false; error: SignInError };

/**
 * Which client asks (013a): only the pinned Claude ids are ever labelled Claude, and with a
 * loopback redirect they get the local label; everything else is unverified (no name, no host).
 */
export type ConsentClientKind = 'claude' | 'claudeLocal' | 'unverified';
const CLIENT_KINDS: readonly string[] = ['claude', 'claudeLocal', 'unverified'];

/** What the consent screen shows (013a's `GET /api/oauth/consent-info`), verified server-side. */
export interface ConsentInfo {
  client: ConsentClientKind;
  redirectHost: string;
  loopback: boolean;
}

/** `signedOut`: no session (go through Entrar with the same query); `invalid`: 400. */
export type ConsentInfoResult =
  { kind: 'ok'; info: ConsentInfo } | { kind: 'invalid' } | { kind: 'signedOut' };

export interface AuthApi {
  getMe(): Promise<Me | null>;
  /** 013a: `oauthQuery` is the page's signed OAuth query, sent as `oauth_query` when present. */
  signIn(email: string, password: string, oauthQuery?: string): Promise<AuthResult>;
  /** 011d. The response body (user, token) is never read: the guard asks `/api/me`. */
  signUp(name: string, email: string, password: string, oauthQuery?: string): Promise<AuthResult>;
  /**
   * 011d. Better Auth answers 200 even if deleting the session row fails, and it clears the
   * cookie either way: `ok` means the request succeeded and the cookie was cleared, not that the
   * server-side session row is guaranteed gone.
   */
  signOut(): Promise<AuthResult>;
  /**
   * 013a. Throws `NetworkError` offline and `ConsentInfoError` on any other unexpected answer, so
   * the screen shows its retryable error state.
   */
  consentInfo(query: string): Promise<ConsentInfoResult>;
  /**
   * 013a. `oauthQuery` is exactly the query consent-info verified; it travels in the body as
   * `oauth_query`. `redirect` is required.
   */
  consent(accept: boolean, oauthQuery: string, userId: string): Promise<AuthResult>;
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
    email(args: { email: string; password: string; oauth_query?: string }): ClientResult;
  };
  signUp: {
    email(args: {
      name: string;
      email: string;
      password: string;
      oauth_query?: string;
    }): ClientResult;
  };
  signOut(): ClientResult;
  oauth2: {
    consent(args: {
      accept: boolean;
      oauth_query: string;
      fetchOptions?: { headers: Record<string, string> };
    }): ClientResult;
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

// eslint-disable-next-line no-control-regex -- control characters are exactly what is rejected
const UNSAFE_URL = /[\\\s\u0000-\u001f\u007f]/;

/**
 * A server-provided continuation URL: same-origin path or absolute `https:`/`http:`, else null.
 * Never `javascript:` or `data:`.
 */
export function safeRedirect(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw === '' || raw.length > 4096) return null;
  // Like `next.ts`: whitespace, backslashes and control characters are never in a real URL here.
  if (UNSAFE_URL.test(raw)) return null;
  if (raw.startsWith('/')) {
    if (raw.startsWith('//') || raw.startsWith('/\\')) return null;
    // Dot segments (`/.//evil.example`, `/%2e//evil.example`) can collapse into `//host`.
    try {
      const u = new URL(raw, 'http://prato.invalid');
      return u.origin === 'http://prato.invalid' && !u.pathname.startsWith('//') ? raw : null;
    } catch {
      return null;
    }
  }
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function redirectOf(data: unknown): string | null {
  if (!isRecord(data) || data.redirect !== true) return null;
  return safeRedirect(data.url);
}

/** `{ ok }` or `{ status, code }` only: `message` is server text, never rendered or logged. */
async function call(run: () => ClientResult): Promise<AuthResult> {
  try {
    const { data, error } = await run();
    if (!error) {
      const redirect = redirectOf(data);
      return redirect ? { ok: true, redirect } : { ok: true };
    }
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

const ROLES: readonly unknown[] = ['owner', 'partner'] satisfies HouseholdRole[];

/** `{ id, name, role }` or `null`; `undefined` when malformed (wrong type, unknown role). */
function pickHousehold(v: unknown): MeHousehold | null | undefined {
  if (v === null) return null;
  if (!isRecord(v)) return undefined;
  const { id, name, role } = v;
  if (typeof id !== 'string' || id === '') return undefined;
  if (name !== null && typeof name !== 'string') return undefined;
  if (!ROLES.includes(role)) return undefined;
  return { id, name, role: role as HouseholdRole };
}

/**
 * Keeps `{ userId, name, email, household }` only; any other field (token, person, …) is dropped.
 * A missing or malformed `household` is malformed `me` (fail closed).
 */
export function pickMe(v: unknown): Me | null {
  if (!isRecord(v)) return null;
  const { userId, name, email } = v;
  if (typeof userId !== 'string' || userId === '') return null;
  if (typeof name !== 'string' || typeof email !== 'string') return null;
  const household = pickHousehold(v.household);
  if (household === undefined) return null;
  return { userId, name, email, household };
}

/** `/api/oauth/consent-info` answered with something unexpected. Carries no body text. */
export class ConsentInfoError extends Error {
  constructor(readonly status: number) {
    super(`consent-info ${String(status)}`);
    this.name = 'ConsentInfoError';
  }
}

/** Keeps the three display fields only, with strict types; anything else is null. */
export function pickConsentInfo(v: unknown): ConsentInfo | null {
  if (!isRecord(v)) return null;
  const { client, redirectHost, loopback } = v;
  if (typeof client !== 'string' || !CLIENT_KINDS.includes(client)) return null;
  if (typeof redirectHost !== 'string' || redirectHost === '' || typeof loopback !== 'boolean') {
    return null;
  }
  return { client: client as ConsentClientKind, redirectHost, loopback };
}

export function parseConsentInfo(status: number, body: unknown): ConsentInfoResult {
  if (status === 401) return { kind: 'signedOut' };
  if (status === 400) return { kind: 'invalid' };
  if (status !== 200) throw new ConsentInfoError(status);
  const info = pickConsentInfo(body);
  if (!info) throw new ConsentInfoError(status);
  return { kind: 'ok', info };
}

export function parseMe(status: number, body: unknown): Me | null {
  if (status === 401) return null;
  if (status !== 200) throw new MeError(status);
  const user = isRecord(body) ? body.user : undefined;
  const me = isRecord(user)
    ? pickMe({
        userId: user.id,
        name: user.name,
        email: user.email,
        household: isRecord(body) ? body.household : undefined,
      })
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
    signIn(email, password, oauthQuery) {
      return call(() =>
        client.signIn.email({
          email,
          password,
          ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
        }),
      );
    },
    signUp(name, email, password, oauthQuery) {
      return call(() =>
        client.signUp.email({
          name,
          email,
          password,
          ...(oauthQuery ? { oauth_query: oauthQuery } : {}),
        }),
      );
    },
    signOut() {
      return call(() => client.signOut());
    },
    async consentInfo(query) {
      let res: Response;
      try {
        res = await fetchImpl(`/api/oauth/consent-info?${query}`, {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new NetworkError();
      }
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // Status alone decides below.
      }
      return parseConsentInfo(res.status, body);
    },
    async consent(accept, oauthQuery, userId) {
      // The server refuses (409) when the session is no longer the person the screen named.
      const res = await call(() =>
        client.oauth2.consent({
          accept,
          oauth_query: oauthQuery,
          fetchOptions: { headers: { 'x-prato-consent-user': userId } },
        }),
      );
      // A success without a continuation URL cannot finish the authorization.
      if (res.ok && !res.redirect) return { ok: false, error: { status: 0 } };
      return res;
    },
  };
}
