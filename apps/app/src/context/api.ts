/**
 * Context adapter (specs 029c, 029g): the only place that knows `GET /api/household/context`,
 * `POST /api/household/context/ops` and the caller's private `GET /api/me/context` and
 * `POST /api/me/context/ops` (029b). The router context carries a `ContextApi`, so tests pass a
 * fake. The household parser never reads `week.own`: private data reaches the client only through
 * `me()`. Errors are `{ status, code, issues? }`: server text is never rendered.
 */
import {
  CONTEXT_ISSUE_CODES,
  addDays,
  isIsoDate,
  validateHouseholdContext,
  validatePersonContext,
  weekdayOf,
} from '@prato/domain';
import type {
  ContextIssueCode,
  HouseholdContext,
  HouseholdOp,
  IsoDate,
  PersonContext,
  PersonOp,
} from '@prato/domain';

/** What a write returns: the document and its revision. */
export interface ContextAndRev {
  context: HouseholdContext;
  rev: number;
}

/** The cached read (spec 029e): the document, its revision and the server's week start (a Monday). */
export interface StoredContext extends ContextAndRev {
  weekStart: IsoDate;
}

/** The caller's private document (spec 029g): only from `GET /api/me/context`. */
export interface PersonContextAndRev {
  context: PersonContext;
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

export type PersonOpsResult =
  | { ok: true; context: PersonContext; rev: number }
  | { ok: false; error: ContextHttpError | 'network' };

export interface ContextApi {
  /** `GET /api/household/context`; throws on a network failure, a non-200 or a malformed body. */
  household(): Promise<StoredContext>;
  /** `POST /api/household/context/ops`. */
  householdOps(ops: HouseholdOp[]): Promise<OpsResult>;
  /** `GET /api/me/context` (the caller's own private modes); throws like `household()`. */
  me(): Promise<PersonContextAndRev>;
  /** `POST /api/me/context/ops`. */
  meOps(ops: PersonOp[]): Promise<PersonOpsResult>;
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

/**
 * Strict parser for the private `{ context, rev }` (spec 029g): `rev` an integer >= 0 and a
 * document `validatePersonContext` accepts. Returns a fresh object with exactly those two keys.
 */
export function parsePersonContextResponse(body: unknown): PersonContextAndRev {
  if (!isRecord(body)) throw new ContextParseError();
  const { context, rev } = body;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0) throw new ContextParseError();
  if (!validatePersonContext(context).ok) throw new ContextParseError();
  return { context: context as PersonContext, rev };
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
  async function get<T>(url: string, parse: (body: unknown) => T): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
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
    return parse(await jsonOf(res));
  }

  async function post<C>(
    url: string,
    ops: readonly unknown[],
    parse: (body: unknown) => { context: C; rev: number },
  ): Promise<
    { ok: true; context: C; rev: number } | { ok: false; error: ContextHttpError | 'network' }
  > {
    let res: Response;
    try {
      res = await fetchImpl(url, {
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
        return { ok: true, ...parse(body) };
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
  }

  return {
    household: () => get('/api/household/context', parseHouseholdContextGet),
    householdOps: (ops) => post('/api/household/context/ops', ops, parseHouseholdContextResponse),
    me: () => get('/api/me/context', parsePersonContextResponse),
    meOps: (ops) => post('/api/me/context/ops', ops, parsePersonContextResponse),
  };
}
