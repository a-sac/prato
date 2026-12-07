/**
 * Household context adapter (spec 029c): the only place that knows `GET /api/household/context`
 * and `POST /api/household/context/ops` (029b). The router context carries a `ContextApi`, so
 * tests pass a fake. The parser keeps `{ context, rev }` only: `week` (which carries the caller's
 * private modes) is dropped unread. Errors are `{ status, code, issues? }`: server text is never
 * rendered.
 */
import { CONTEXT_ISSUE_CODES, validateHouseholdContext } from '@prato/domain';
import type { ContextIssueCode, HouseholdContext, HouseholdOp } from '@prato/domain';

export interface StoredContext {
  context: HouseholdContext;
  rev: number;
}

export interface ContextHttpError {
  status: number;
  code: string | undefined;
  /** Issue codes only (known vocabulary), at most the first few. */
  issues?: ContextIssueCode[];
}

export type OpsResult =
  | { ok: true; context: HouseholdContext; rev: number }
  | { ok: false; error: ContextHttpError | 'network' };

export interface ContextApi {
  /** `GET /api/household/context`; throws on a network failure, a non-200 or a malformed body. */
  household(): Promise<StoredContext>;
  /** `POST /api/household/context/ops`. */
  householdOps(ops: HouseholdOp[]): Promise<OpsResult>;
}

export class ContextParseError extends Error {
  override readonly name = 'ContextParseError';
  constructor() {
    super('context_malformed');
  }
}

/** `status` 0 = network. */
export class ContextLoadError extends Error {
  override readonly name = 'ContextLoadError';
  constructor(readonly status: number) {
    super('context_unavailable');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Strict parser for `{ context, rev, week? }` and `{ context, rev }`: returns `{ context, rev }`
 * only. Throws `ContextParseError` unless `rev` is an integer >= 0 and the document validates
 * against its own pattern keys.
 */
export function parseHouseholdContextResponse(body: unknown): StoredContext {
  if (!isRecord(body)) throw new ContextParseError();
  const { context, rev } = body;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0) throw new ContextParseError();
  if (!isRecord(context) || !isRecord(context.pattern)) throw new ContextParseError();
  if (!validateHouseholdContext(context, Object.keys(context.pattern)).ok) {
    throw new ContextParseError();
  }
  return { context: context as unknown as HouseholdContext, rev };
}

const MAX_ISSUES = 5;

function parseIssues(v: unknown): ContextIssueCode[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const known: readonly unknown[] = CONTEXT_ISSUE_CODES;
  const out: ContextIssueCode[] = [];
  for (const issue of v.slice(0, MAX_ISSUES)) {
    if (isRecord(issue) && known.includes(issue.code)) out.push(issue.code as ContextIssueCode);
  }
  return out;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

async function jsonOf(res: Response): Promise<unknown> {
  try {
    return (await res.json()) as unknown;
  } catch {
    return undefined;
  }
}

export function createContextApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): ContextApi {
  return {
    async household() {
      let res: Response;
      try {
        res = await fetchImpl('/api/household/context', {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new ContextLoadError(0);
      }
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new ContextLoadError(res.status);
      }
      return parseHouseholdContextResponse(await jsonOf(res));
    },
    async householdOps(ops) {
      let res: Response;
      try {
        res = await fetchImpl('/api/household/context/ops', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ ops }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      const body = await jsonOf(res);
      if (res.ok) {
        try {
          return { ok: true, ...parseHouseholdContextResponse(body) };
        } catch {
          return { ok: false, error: { status: res.status, code: undefined } };
        }
      }
      const code = isRecord(body) && typeof body.code === 'string' ? body.code : undefined;
      const issues = isRecord(body) ? parseIssues(body.issues) : undefined;
      return {
        ok: false,
        error: { status: res.status, code, ...(issues ? { issues } : {}) },
      };
    },
  };
}
