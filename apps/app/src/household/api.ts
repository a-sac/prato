/**
 * Household adapter (spec 012c, 012e): the only place that knows the household and invite
 * endpoints. The router context carries a `HouseholdApi`, so tests pass a fake. Errors are
 * `{ status, code }` only: server text is never rendered or logged. Parsers are strict: they keep
 * exactly the documented keys (never an email of another member, a user id or a token) and throw
 * on anything malformed (fail closed). 012f adds the caller's own sharing switches.
 */
import { HOUSEHOLD_ROLES, MEASUREMENT_LEVELS } from '@prato/domain';
import type { HouseholdRole, SharingPrefs } from '@prato/domain';

export type HouseholdError = { status: number; code: string | undefined } | 'network';

export type HouseholdResult = { ok: true } | { ok: false; error: HouseholdError };

export interface HouseholdMember {
  id: string;
  /** Names only, never emails (ADR-031). */
  displayName: string;
  role: HouseholdRole;
  isSelf: boolean;
  sharing: SharingPrefs;
}

/** The owner's current invite (012a AC5): always `null` for a partner. */
export interface HouseholdInvite {
  email: string;
  expiresAt: string;
  status: 'open' | 'expired';
}

export interface HouseholdInfo {
  id: string;
  name: string | null;
}

/** `GET /api/household`. */
export interface HouseholdView {
  household: HouseholdInfo;
  members: HouseholdMember[];
  invite: HouseholdInvite | null;
}

/** The link is shown once: it lives only in the caller's component state. */
export type CreateInviteResult =
  { ok: true; url: string; expiresAt: string } | { ok: false; error: HouseholdError };

export type RenameResult =
  { ok: true; household: HouseholdInfo } | { ok: false; error: HouseholdError };

export type SharingResult =
  { ok: true; sharing: SharingPrefs } | { ok: false; error: HouseholdError };

export interface HouseholdApi {
  /** `GET /api/household`; throws on a network failure, a non-200 or a malformed body. */
  get(): Promise<HouseholdView>;
  /** `POST /api/household`; the server trims and turns a blank name into `null`. */
  create(name: string): Promise<HouseholdResult>;
  /** `POST /api/invites/accept`; the token travels only in this body. */
  acceptInvite(token: string): Promise<HouseholdResult>;
  /** `POST /api/household/invite` (owner); replaces any open invite. */
  createInvite(email: string): Promise<CreateInviteResult>;
  /** `DELETE /api/household/invite` (owner). */
  revokeInvite(): Promise<HouseholdResult>;
  /** `PATCH /api/household` (owner); `null` clears the name. */
  rename(name: string | null): Promise<RenameResult>;
  /**
   * `PATCH /api/me/sharing` (012f AC18): the caller's own row only. The body carries just the
   * changed key(s), never a person id; the server scopes it to the session (012b).
   */
  setSharing(patch: Partial<SharingPrefs>): Promise<SharingResult>;
}

export class HouseholdParseError extends Error {
  override readonly name = 'HouseholdParseError';
  constructor() {
    super('household_malformed');
  }
}

export class HouseholdLoadError extends Error {
  override readonly name = 'HouseholdLoadError';
  constructor(readonly status: number) {
    super('household_unavailable');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function fail(): never {
  throw new HouseholdParseError();
}

const str = (v: unknown): string => (typeof v === 'string' ? v : fail());
const bool = (v: unknown): boolean => (typeof v === 'boolean' ? v : fail());
function oneOf<T extends string>(values: readonly T[], v: unknown): T {
  return (values as readonly unknown[]).includes(v) ? (v as T) : fail();
}

function parseInfo(v: unknown): HouseholdInfo {
  if (!isRecord(v)) fail();
  return { id: str(v.id), name: v.name === null ? null : str(v.name) };
}

function parseSharing(v: unknown): SharingPrefs {
  if (!isRecord(v)) fail();
  return {
    personalMeals: bool(v.personalMeals),
    portions: bool(v.portions),
    plan: bool(v.plan),
    goals: bool(v.goals),
    logs: bool(v.logs),
    supplements: bool(v.supplements),
    training: bool(v.training),
    measurements: oneOf(MEASUREMENT_LEVELS, v.measurements),
  };
}

function parseMember(v: unknown): HouseholdMember {
  if (!isRecord(v)) fail();
  return {
    id: str(v.id),
    displayName: str(v.displayName),
    role: oneOf(HOUSEHOLD_ROLES, v.role),
    isSelf: bool(v.isSelf),
    sharing: parseSharing(v.sharing),
  };
}

function parseInvite(v: unknown): HouseholdInvite | null {
  if (v === null) return null;
  if (!isRecord(v)) fail();
  return {
    email: str(v.email),
    expiresAt: str(v.expiresAt),
    status: oneOf(['open', 'expired'] as const, v.status),
  };
}

/** Strict `GET /api/household` parser (012e AC10). Throws `HouseholdParseError`. */
export function parseHousehold(body: unknown): HouseholdView {
  if (!isRecord(body) || !Array.isArray(body.members)) fail();
  return {
    household: parseInfo(body.household),
    members: body.members.map(parseMember),
    invite: parseInvite(body.invite),
  };
}

/** Only an http(s) URL is ever put in the read-only field or handed to the share sheet. */
function inviteLink(body: unknown): { url: string; expiresAt: string } | null {
  if (!isRecord(body) || typeof body.url !== 'string' || typeof body.expiresAt !== 'string') {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(body.url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (Number.isNaN(Date.parse(body.expiresAt))) return null;
  return { url: body.url, expiresAt: body.expiresAt };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

async function codeOf(res: Response): Promise<string | undefined> {
  try {
    const body: unknown = await res.json();
    if (typeof body !== 'object' || body === null) return undefined;
    const code: unknown = (body as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}

export function createHouseholdApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): HouseholdApi {
  /** `undefined` body: no body and no content type (DELETE). */
  async function send(method: string, url: string, body?: unknown): Promise<Response | 'network'> {
    try {
      return await fetchImpl(url, {
        method,
        credentials: 'same-origin',
        headers:
          body === undefined
            ? { accept: 'application/json' }
            : { accept: 'application/json', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      return 'network';
    }
  }

  const failure = async (res: Response | 'network') => ({
    ok: false as const,
    error:
      res === 'network' ? ('network' as const) : { status: res.status, code: await codeOf(res) },
  });

  async function jsonOf(res: Response): Promise<unknown> {
    try {
      return (await res.json()) as unknown;
    } catch {
      return undefined;
    }
  }

  async function plain(method: string, url: string, body?: unknown): Promise<HouseholdResult> {
    const res = await send(method, url, body);
    if (res === 'network' || !res.ok) return failure(res);
    // Drain without keeping anything: `me` / `household` are refetched instead.
    await res.text().catch(() => undefined);
    return { ok: true };
  }

  return {
    async get() {
      const res = await send('GET', '/api/household');
      if (res === 'network') throw new HouseholdLoadError(0);
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new HouseholdLoadError(res.status);
      }
      return parseHousehold(await jsonOf(res));
    },
    create: (name) => plain('POST', '/api/household', { name }),
    acceptInvite: (token) => plain('POST', '/api/invites/accept', { token }),
    async createInvite(email) {
      const res = await send('POST', '/api/household/invite', { email });
      if (res === 'network' || !res.ok) return failure(res);
      const link = inviteLink(await jsonOf(res));
      return link
        ? { ok: true, ...link }
        : { ok: false, error: { status: res.status, code: undefined } };
    },
    revokeInvite: () => plain('DELETE', '/api/household/invite'),
    async rename(name) {
      const res = await send('PATCH', '/api/household', { name });
      if (res === 'network' || !res.ok) return failure(res);
      const body = await jsonOf(res);
      try {
        return { ok: true, household: parseInfo(isRecord(body) ? body.household : undefined) };
      } catch {
        return { ok: false, error: { status: res.status, code: undefined } };
      }
    },
    async setSharing(patch) {
      const res = await send('PATCH', '/api/me/sharing', patch);
      if (res === 'network' || !res.ok) return failure(res);
      const body = await jsonOf(res);
      try {
        return { ok: true, sharing: parseSharing(isRecord(body) ? body.sharing : undefined) };
      } catch {
        return { ok: false, error: { status: res.status, code: undefined } };
      }
    },
  };
}
