/**
 * Household context adapter (spec 029c): the only place that knows `GET /api/household/context`
 * and `POST /api/household/context/ops` (029b). The router context carries a `ContextApi`, so
 * tests pass a fake. The parser keeps `{ context, rev }` only: `week` (which carries the caller's
 * private modes) is dropped unread. Errors are `{ status, code, issues? }`: server text is never
 * rendered.
 */
import {
  CONTEXT_ISSUE_CODES,
  addDays,
  isIsoDate,
  validateHouseholdContext,
  weekdayOf,
} from '@prato/domain';
import type { ContextIssueCode, HouseholdContext, HouseholdOp, IsoDate } from '@prato/domain';

/** What a write returns: the document and its revision. */
export interface ContextAndRev {
  context: HouseholdContext;
  rev: number;
}

/** The cached read (spec 029e): the document, its revision and the server's week start (a Monday). */
export interface StoredContext extends ContextAndRev {
  weekStart: IsoDate;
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
export function parseHouseholdContextResponse(body: unknown): ContextAndRev {
  if (!isRecord(body)) throw new ContextParseError();
  const { context, rev } = body;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0) throw new ContextParseError();
  if (!isRecord(context) || !isRecord(context.pattern)) throw new ContextParseError();
  if (!validateHouseholdContext(context, Object.keys(context.pattern)).ok) {
    throw new ContextParseError();
  }
  return { context: context as unknown as HouseholdContext, rev };
}

/**
 * Strict parser for the GET body (spec 029e AC7): the write parser's checks plus `week.days`, an
 * array of 7 records with consecutive ISO dates starting on a Monday. Nothing else in `week` is
 * read; the result has exactly `context`, `rev` and `weekStart`, so `week.own` never enters the
 * client.
 */
export function parseHouseholdContextGet(body: unknown): StoredContext {
  const { context, rev } = parseHouseholdContextResponse(body);
  const week = (body as Record<string, unknown>).week;
  if (!isRecord(week) || !Array.isArray(week.days) || week.days.length !== 7) {
    throw new ContextParseError();
  }
  const dates: unknown[] = week.days.map((d: unknown) => (isRecord(d) ? d.date : undefined));
  const first = dates[0];
  if (!isIsoDate(first) || weekdayOf(first) !== 0) throw new ContextParseError();
  dates.forEach((d, i) => {
    if (d !== addDays(first, i)) throw new ContextParseError();
  });
  return { context, rev, weekStart: first };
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
      return parseHouseholdContextGet(await jsonOf(res));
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
