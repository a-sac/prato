/**
 * Cost-estimate adapter (spec 064c): the only place that knows `GET /api/shopping/estimate`
 * (064b). The parser is strict and fails closed: any shape drift is a load error, never a guess.
 * Errors carry a status only: server text is never rendered.
 */
export interface EstimateMoney {
  low: number;
  mid: number;
  high: number;
}

export type EstimateConfidence = 'high' | 'medium' | 'low';

export interface EstimateStore extends EstimateMoney {
  id: string;
  name: string;
  coverage: number;
  eligible: boolean;
  confidence: EstimateConfidence;
  priced: number;
  missing: number;
  assumed: number;
  promoLines: number;
}

export type EstimateVerdict =
  | { kind: 'unknown'; reason: 'noPrices' | 'oneStore' | 'lowCoverage' }
  | { kind: 'cheapest'; storeId: string; saving: EstimateMoney }
  | { kind: 'similar'; storeIds: string[] };

export interface EstimateSplit {
  primary: string;
  secondary: string;
  moved: string[];
  fills: string[];
  saving: EstimateMoney;
}

export type BudgetState = 'over' | 'near' | 'withinSoFar' | 'within';

export interface Estimate {
  start: string;
  lines: number;
  settings: { budgetCents: number | null; mainStoreId: string | null };
  stores: EstimateStore[];
  verdict: EstimateVerdict;
  split: EstimateSplit | null;
  reference: (EstimateMoney & { storeId: string; missing: number }) | null;
  missing: string[];
  budget: { status: BudgetState; over: EstimateMoney | null } | null;
  names: Record<string, string>;
}

export interface EstimateApi {
  /** `GET /api/shopping/estimate?start=`; throws `EstimateLoadError` on any failure. */
  get: (start: string) => Promise<Estimate>;
}

export class EstimateLoadError extends Error {
  override readonly name = 'EstimateLoadError';
  constructor(readonly status: number) {
    super(`estimate_load_${String(status)}`);
  }
}

const bad = (): never => {
  throw new EstimateLoadError(200);
};
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const rec = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : bad());
const str = (v: unknown): string => (typeof v === 'string' ? v : bad());
const bool = (v: unknown): boolean => (typeof v === 'boolean' ? v : bad());
const int = (v: unknown): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : bad();
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : bad());
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : bad());
const strs = (v: unknown): string[] => arr(v).map(str);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T => {
  const s = str(v);
  return (allowed as readonly string[]).includes(s) ? (s as T) : bad();
};

function money(v: unknown): EstimateMoney {
  const r = rec(v);
  return { low: int(r.low), mid: int(r.mid), high: int(r.high) };
}

function store(v: unknown): EstimateStore {
  const r = rec(v);
  return {
    id: str(r.id),
    name: str(r.name),
    ...money(r),
    coverage: num(r.coverage),
    eligible: bool(r.eligible),
    confidence: oneOf(r.confidence, ['high', 'medium', 'low'] as const),
    priced: int(r.priced),
    missing: int(r.missing),
    assumed: int(r.assumed),
    promoLines: int(r.promoLines),
  };
}

function verdict(v: unknown): EstimateVerdict {
  const r = rec(v);
  const kind = oneOf(r.kind, ['unknown', 'cheapest', 'similar'] as const);
  if (kind === 'cheapest') return { kind, storeId: str(r.storeId), saving: money(r.saving) };
  if (kind === 'similar') return { kind, storeIds: strs(r.storeIds) };
  return { kind, reason: oneOf(r.reason, ['noPrices', 'oneStore', 'lowCoverage'] as const) };
}

/** Strict parser for the 064b body. */
export function parseEstimate(body: unknown): Estimate {
  const r = rec(body);
  const settings = rec(r.settings);
  const split = r.split === null ? null : rec(r.split);
  const reference = r.reference === null ? null : rec(r.reference);
  const budget = r.budget === null ? null : rec(r.budget);
  const names = rec(r.names);
  return {
    start: str(r.start),
    lines: int(r.lines),
    settings: {
      budgetCents: settings.budgetCents === null ? null : int(settings.budgetCents),
      mainStoreId: settings.mainStoreId === null ? null : str(settings.mainStoreId),
    },
    stores: arr(r.stores).map(store),
    verdict: verdict(r.verdict),
    split: split && {
      primary: str(split.primary),
      secondary: str(split.secondary),
      moved: strs(split.moved),
      fills: strs(split.fills),
      saving: money(split.saving),
    },
    reference: reference && {
      storeId: str(reference.storeId),
      ...money(reference),
      missing: int(reference.missing),
    },
    missing: strs(r.missing),
    budget: budget && {
      status: oneOf(budget.status, ['over', 'near', 'withinSoFar', 'within'] as const),
      over: budget.over === null ? null : money(budget.over),
    },
    names: Object.fromEntries(Object.entries(names).map(([k, v]) => [k, str(v)])),
  };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createEstimateApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): EstimateApi {
  return {
    get: async (start) => {
      let res: Response;
      try {
        res = await fetchImpl(`/api/shopping/estimate?start=${encodeURIComponent(start)}`, {
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new EstimateLoadError(0);
      }
      if (res.status !== 200) throw new EstimateLoadError(res.status);
      return parseEstimate(await res.json().catch(() => bad()));
    },
  };
}
