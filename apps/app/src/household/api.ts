/**
 * Household adapter (spec 012c): the only place that knows the household and invite endpoints.
 * The router context carries a `HouseholdApi`, so tests pass a fake. Errors are `{ status, code }`
 * only: server text is never rendered or logged. 012e/012f add `get`, invites, rename and sharing.
 */
export type HouseholdError = { status: number; code: string | undefined } | 'network';

export type HouseholdResult = { ok: true } | { ok: false; error: HouseholdError };

export interface HouseholdApi {
  /** `POST /api/household`; the server trims and turns a blank name into `null`. */
  create(name: string): Promise<HouseholdResult>;
  /** `POST /api/invites/accept`; the token travels only in this body. */
  acceptInvite(token: string): Promise<HouseholdResult>;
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
  async function post(url: string, body: unknown): Promise<HouseholdResult> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, error: 'network' };
    }
    if (res.ok) {
      // Drain without keeping anything: `me` is refetched instead.
      await res.text().catch(() => undefined);
      return { ok: true };
    }
    return { ok: false, error: { status: res.status, code: await codeOf(res) } };
  }

  return {
    create: (name) => post('/api/household', { name }),
    acceptInvite: (token) => post('/api/invites/accept', { token }),
  };
}
