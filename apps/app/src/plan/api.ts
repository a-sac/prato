/**
 * Plan adapter (spec 023c, 023d): the only place that knows `/api/me/plan` (023b). The router context
 * carries a `PlanApi`, so tests pass a fake. The parser is strict and fails closed: a malformed body
 * throws, and a version's content must pass `validatePlanRules` apart from value-level issues the
 * person can fix in review (`badShape` or `unknownKey` mean the body is not a plan at all). Errors
 * carry a status only: server text is never rendered.
 */
import { PLAN_ISSUE_CODES, validatePlanRules } from '@prato/domain';
import type { PlanEdit, PlanIssueCode, PlanRulesContent, PlanSource } from '@prato/domain';

export interface PlanVersionView {
  version: number;
  /** The CAS token (`updatedAt` with milliseconds). */
  rev: string;
  source: PlanSource;
  basedOn: number | null;
  effectiveFrom: string | null;
  activatedAt: string | null;
  updatedAt: string;
  content: PlanRulesContent;
}

export interface PlanState {
  /** The household's calendar day. */
  today: string;
  active: PlanVersionView | null;
  draft: PlanVersionView | null;
}

export interface PlanApi {
  /** `GET /api/me/plan`; throws on a network failure, a non-200 or a malformed body. */
  get(): Promise<PlanState>;
  /** `POST /api/me/plan/draft/edits` (023e); never throws. */
  edit(input: {
    expect: { version: number; rev: string } | null;
    edit: PlanEdit;
  }): Promise<PlanEditOutcome>;
  /** `POST /api/me/plan/draft/activate` (023d); never throws. */
  activate(input: {
    version: number;
    rev: string;
    effectiveFrom: string;
  }): Promise<PlanActionResult>;
  /** `POST /api/me/plan/draft/discard` (023d); never throws. */
  discard(input: { version: number; rev: string }): Promise<PlanActionResult>;
}

/** Why an activate or discard failed; server text is never kept, only this classification. */
export type PlanActionFailure =
  | {
      kind:
        'network' | 'changed' | 'notFound' | 'dateInvalid' | 'invalid' | 'unauthorized' | 'other';
    }
  | { kind: 'beforeActive'; activeFrom: string | null };

export type PlanActionResult = { ok: true } | { ok: false; failure: PlanActionFailure };

/** One validation issue as the server reports it: a code, a content path and numeric params. */
export interface PlanIssueView {
  code: PlanIssueCode;
  path: string;
  params?: Record<string, number>;
}

export type PlanEditFailure = PlanActionFailure | { kind: 'rejected'; issues: PlanIssueView[] };

export type PlanEditOutcome =
  { ok: true; draft: PlanVersionView } | { ok: false; failure: PlanEditFailure };

export class PlanParseError extends Error {
  override readonly name = 'PlanParseError';
  constructor() {
    super('plan_malformed');
  }
}

export class PlanLoadError extends Error {
  override readonly name = 'PlanLoadError';
  constructor(readonly status: number) {
    super('plan_unavailable');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function fail(): never {
  throw new PlanParseError();
}

const str = (v: unknown): string => (typeof v === 'string' ? v : fail());
const strOrNull = (v: unknown): string | null => (v === null ? null : str(v));
const SOURCES: readonly string[] = ['pdf', 'images', 'manual', 'claude'];

export function parseVersion(v: unknown): PlanVersionView {
  if (!isRecord(v)) return fail();
  const { version, basedOn, source, content } = v;
  if (typeof version !== 'number' || !Number.isInteger(version)) return fail();
  if (basedOn !== null && (typeof basedOn !== 'number' || !Number.isInteger(basedOn)))
    return fail();
  if (typeof source !== 'string' || !SOURCES.includes(source)) return fail();
  const checked = validatePlanRules(content);
  if (checked.errors.some((e) => e.code === 'badShape' || e.code === 'unknownKey')) return fail();
  return {
    version,
    rev: str(v.rev),
    source: source as PlanSource,
    basedOn,
    effectiveFrom: strOrNull(v.effectiveFrom),
    activatedAt: strOrNull(v.activatedAt),
    updatedAt: str(v.updatedAt),
    content: content as PlanRulesContent,
  };
}

/** Strict `GET /api/me/plan` parser. Throws `PlanParseError`. */
export function parsePlanState(body: unknown): PlanState {
  if (!isRecord(body)) return fail();
  return {
    today: str(body.today),
    active: body.active === null ? null : parseVersion(body.active),
    draft: body.draft === null ? null : parseVersion(body.draft),
  };
}

const MAX_ISSUES = 25;

/** Keeps the well-formed issues of a `PLAN_INVALID` body; anything else is dropped, never shown. */
export function parseIssues(body: unknown): PlanIssueView[] {
  if (!isRecord(body) || !Array.isArray(body.issues)) return [];
  const out: PlanIssueView[] = [];
  for (const raw of body.issues as unknown[]) {
    if (out.length >= MAX_ISSUES) break;
    if (!isRecord(raw)) continue;
    const { code, path, params } = raw;
    if (typeof path !== 'string' || !PLAN_ISSUE_CODES.some((c) => c === code)) continue;
    const issue: PlanIssueView = { code: code as PlanIssueCode, path };
    if (isRecord(params)) {
      const nums = Object.entries(params).filter(
        (e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]),
      );
      if (nums.length > 0) issue.params = Object.fromEntries(nums);
    }
    out.push(issue);
  }
  return out;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function classify(status: number, body: unknown): PlanActionFailure {
  if (status === 401) return { kind: 'unauthorized' };
  if (status === 404) return { kind: 'notFound' };
  if (status === 409) return { kind: 'changed' };
  if (status === 400 && isRecord(body)) {
    if (body.code === 'PLAN_DATE_INVALID') return { kind: 'dateInvalid' };
    if (body.code === 'PLAN_INVALID') return { kind: 'invalid' };
    if (body.code === 'PLAN_DATE_BEFORE_ACTIVE') {
      const from = body.activeFrom;
      return {
        kind: 'beforeActive',
        activeFrom: typeof from === 'string' && DAY.test(from) ? from : null,
      };
    }
  }
  return { kind: 'other' };
}

export function createPlanApi(fetchImpl: FetchLike = (url, init) => fetch(url, init)): PlanApi {
  async function send(
    url: string,
    data: unknown,
  ): Promise<{ status: number; body: unknown } | null> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
    } catch {
      return null;
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    return { status: res.status, body };
  }

  async function post(url: string, data: unknown, okStatus: number): Promise<PlanActionResult> {
    const r = await send(url, data);
    if (!r) return { ok: false, failure: { kind: 'network' } };
    if (r.status === okStatus) return { ok: true };
    return { ok: false, failure: classify(r.status, r.body) };
  }

  return {
    async get() {
      let res: Response;
      try {
        res = await fetchImpl('/api/me/plan', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new PlanLoadError(0);
      }
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new PlanLoadError(res.status);
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return fail();
      }
      return parsePlanState(body);
    },
    async edit(input) {
      const r = await send('/api/me/plan/draft/edits', input);
      if (!r) return { ok: false, failure: { kind: 'network' } };
      if (r.status === 200) {
        try {
          if (isRecord(r.body)) return { ok: true, draft: parseVersion(r.body.draft) };
        } catch {
          // A 200 with a malformed body is not a saved draft the screen can trust.
        }
        return { ok: false, failure: { kind: 'other' } };
      }
      if (r.status === 400 && isRecord(r.body) && r.body.code === 'PLAN_INVALID')
        return { ok: false, failure: { kind: 'rejected', issues: parseIssues(r.body) } };
      return { ok: false, failure: classify(r.status, r.body) };
    },
    activate: (input) => post('/api/me/plan/draft/activate', input, 200),
    discard: (input) => post('/api/me/plan/draft/discard', input, 204),
  };
}
