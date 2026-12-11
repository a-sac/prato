/**
 * Plan adapter (spec 023c): the only place that knows `GET /api/me/plan` (023b). The router context
 * carries a `PlanApi`, so tests pass a fake. The parser is strict and fails closed: a malformed body
 * throws, and a version's content must pass `validatePlanRules` apart from value-level issues the
 * person can fix in review (`badShape` or `unknownKey` mean the body is not a plan at all). Errors
 * carry a status only: server text is never rendered.
 */
import { validatePlanRules } from '@prato/domain';
import type { PlanRulesContent, PlanSource } from '@prato/domain';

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
}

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

function parseVersion(v: unknown): PlanVersionView {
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

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createPlanApi(fetchImpl: FetchLike = (url, init) => fetch(url, init)): PlanApi {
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
  };
}
