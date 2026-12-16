/**
 * Body adapter (spec 025b2): the only place that knows `/api/me/measurements*`,
 * `/api/me/estimate-profile` and `/api/me/estimates*` (025b1). The router context carries a
 * `BodyApi`, so tests pass a fake. Parsers are strict and fail closed. Writes never carry a person
 * id. Server text is never rendered; only issue codes, paths and numbers.
 */
import {
  DAILY_ACTIVITIES,
  ESTIMATE_FLAGS,
  ESTIMATE_GOALS,
  INTENSITIES,
  SESSION_KINDS,
  SEXES,
} from '@prato/domain';
import type {
  BmrMethod,
  DailyActivity,
  Estimate,
  EstimateFlag,
  EstimateGoal,
  Sex,
  Target,
  TrainingSession,
} from '@prato/domain';

export const measurementsKey = ['me', 'measurements'] as const;
export const profileKey = ['me', 'estimate-profile'] as const;
export const estimateKey = ['me', 'estimates'] as const;
export const targetsKey = ['me', 'estimates', 'targets'] as const;

/** The server's default page size of `GET /api/me/measurements` (025b1). */
export const MEASUREMENTS_PAGE = 90;

export interface BodyEntry {
  date: string;
  weightKg: number | null;
  bodyFatPct: number | null;
  waistCm: number | null;
}

/** What the person writes for one day; absent values are omitted. */
export interface MeasurementInput {
  weightKg?: number;
  bodyFatPct?: number;
  waistCm?: number;
}

export interface BodyProfile {
  sex: Sex;
  birthYear: number;
  heightCm: number;
  dailyActivity: DailyActivity;
  trainingDay: TrainingSession[];
  trainingDaysPerWeek: number;
  goal: EstimateGoal | null;
  sportContext: string | null;
}

export type EstimateView =
  | { status: 'ok'; estimate: Estimate }
  | { status: 'needsInput'; missing: ('profile' | 'weight')[] }
  | { status: 'unavailable' };

/** A plan target next to its derived value (025a); `null` when absent or not derivable. */
export interface TargetPairView {
  plan: Target | null;
  derived: Target | null;
  derivedPartial: boolean;
}
export interface DayTargetsView {
  kcal: TargetPairView;
  proteinG: TargetPairView;
}
export type PlanTargetsView =
  { plan: false } | { plan: true; days: { rest: DayTargetsView; training?: DayTargetsView } };

export interface ApiIssue {
  code: string;
  path: string;
  params?: Record<string, number>;
}

export type Failure = { status: number } | 'network';
export type WriteResult = { ok: true } | { ok: false; error: Failure; issues: ApiIssue[] };

export interface BodyApi {
  /**
   * Newest first, one page (`MEASUREMENTS_PAGE`), strictly before `before` when given. Throws on a
   * network failure, a non-200 or a malformed body.
   */
  list(before?: string): Promise<BodyEntry[]>;
  /** The server's entry for `date`, whatever page it is on, or `null`. Throws like `list`. */
  get(date: string): Promise<BodyEntry | null>;
  save(date: string, input: MeasurementInput): Promise<WriteResult>;
  remove(date: string): Promise<WriteResult>;
  getProfile(): Promise<BodyProfile | null>;
  saveProfile(profile: BodyProfile): Promise<WriteResult>;
  getEstimate(): Promise<EstimateView>;
  /** The caller's own active plan targets and derived ones (side-by-side card). Throws like `list`. */
  getTargets(): Promise<PlanTargetsView>;
  /** The person's own claim that their dietitian reviewed the estimate. */
  setReview(confirmed: boolean): Promise<WriteResult>;
}

export class BodyLoadError extends Error {
  override readonly name = 'BodyLoadError';
  readonly status: number | null;
  constructor(status: number | null = null) {
    super('body_unavailable');
    this.status = status;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const numOrNull = (v: unknown): number | null => {
  if (v === null) return null;
  if (!isNum(v)) throw new BodyLoadError();
  return v;
};
const oneOf = <T extends string>(list: readonly T[], v: unknown): T => {
  if (typeof v !== 'string' || !list.includes(v as T)) throw new BodyLoadError();
  return v as T;
};
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

export function parseEntry(raw: unknown): BodyEntry {
  if (!isObj(raw) || !isDate(raw.date)) throw new BodyLoadError();
  return {
    date: raw.date,
    weightKg: numOrNull(raw.weightKg),
    bodyFatPct: numOrNull(raw.bodyFatPct),
    waistCm: numOrNull(raw.waistCm),
  };
}

export function parseEntries(body: unknown): BodyEntry[] {
  if (!isObj(body) || !Array.isArray(body.entries)) throw new BodyLoadError();
  return (body.entries as unknown[]).map(parseEntry);
}

export function parseEntryOrNull(body: unknown): BodyEntry | null {
  if (!isObj(body) || !('entry' in body)) throw new BodyLoadError();
  return body.entry === null ? null : parseEntry(body.entry);
}

function parseSession(raw: unknown): TrainingSession {
  if (!isObj(raw) || !isNum(raw.minutes)) throw new BodyLoadError();
  return {
    kind: oneOf(SESSION_KINDS, raw.kind),
    minutes: raw.minutes,
    intensity: oneOf(INTENSITIES, raw.intensity),
  };
}

export function parseProfile(body: unknown): BodyProfile | null {
  if (!isObj(body) || !('profile' in body)) throw new BodyLoadError();
  const p = body.profile;
  if (p === null) return null;
  if (
    !isObj(p) ||
    !isNum(p.birthYear) ||
    !isNum(p.heightCm) ||
    !isNum(p.trainingDaysPerWeek) ||
    !Array.isArray(p.trainingDay) ||
    (p.sportContext !== null && typeof p.sportContext !== 'string')
  ) {
    throw new BodyLoadError();
  }
  return {
    sex: oneOf(SEXES, p.sex),
    birthYear: p.birthYear,
    heightCm: p.heightCm,
    dailyActivity: oneOf(DAILY_ACTIVITIES, p.dailyActivity),
    trainingDay: (p.trainingDay as unknown[]).map(parseSession),
    trainingDaysPerWeek: p.trainingDaysPerWeek,
    goal: p.goal === null ? null : oneOf(ESTIMATE_GOALS, p.goal),
    sportContext: p.sportContext,
  };
}

const TARGET_SOURCES = ['dietitian', 'derived', 'estimated'] as const;

/** A plan or derived target as stored (any source, point or range). */
function parseAnyTarget(raw: unknown): Target | null {
  if (raw === null) return null;
  if (!isObj(raw) || !isNum(raw.min) || !isNum(raw.max) || raw.min > raw.max) {
    throw new BodyLoadError();
  }
  return {
    min: raw.min,
    max: raw.max,
    source: oneOf(TARGET_SOURCES, raw.source),
    reviewStatus: oneOf(['pending', 'confirmedByDietitian'] as const, raw.reviewStatus),
  };
}

function parsePair(raw: unknown): TargetPairView {
  if (!isObj(raw) || typeof raw.derivedPartial !== 'boolean') throw new BodyLoadError();
  return {
    plan: parseAnyTarget(raw.plan),
    derived: parseAnyTarget(raw.derived),
    derivedPartial: raw.derivedPartial,
  };
}

function parseDayTargets(raw: unknown): DayTargetsView {
  if (!isObj(raw)) throw new BodyLoadError();
  return { kcal: parsePair(raw.kcal), proteinG: parsePair(raw.proteinG) };
}

export function parseTargets(body: unknown): PlanTargetsView {
  if (!isObj(body)) throw new BodyLoadError();
  if (body.plan === false) return { plan: false };
  if (body.plan !== true || !isObj(body.days)) throw new BodyLoadError();
  const { days } = body;
  return {
    plan: true,
    days: {
      rest: parseDayTargets(days.rest),
      ...(days.training === undefined ? {} : { training: parseDayTargets(days.training) }),
    },
  };
}

function parseTarget(raw: unknown): Target {
  if (!isObj(raw) || !isNum(raw.min) || !isNum(raw.max)) throw new BodyLoadError();
  return {
    min: raw.min,
    max: raw.max,
    source: 'estimated',
    reviewStatus: oneOf(['pending', 'confirmedByDietitian'] as const, raw.reviewStatus),
  };
}

function parseDay(raw: unknown) {
  if (!isObj(raw)) throw new BodyLoadError();
  return { kcal: parseTarget(raw.kcal), proteinG: parseTarget(raw.proteinG) };
}

const pair = (v: unknown): readonly [number, number] => {
  if (!Array.isArray(v) || v.length !== 2 || !isNum(v[0]) || !isNum(v[1]))
    throw new BodyLoadError();
  return [v[0], v[1]];
};

function parseEstimate(raw: unknown): Estimate {
  if (!isObj(raw) || !isObj(raw.daily) || !isObj(raw.bmr) || !isObj(raw.basis)) {
    throw new BodyLoadError();
  }
  const { daily, bmr, basis } = raw;
  const bf = basis.bodyFatUsed;
  if (
    !isNum(bmr.min) ||
    !isNum(bmr.max) ||
    !Array.isArray(bmr.methods) ||
    !isNum(basis.weightKg) ||
    !isDate(basis.weightDate) ||
    !isNum(basis.ageYears) ||
    !isNum(basis.trainingDaysPerWeek) ||
    !Array.isArray(raw.flags) ||
    typeof raw.reviewKey !== 'string'
  ) {
    throw new BodyLoadError();
  }
  let bodyFatUsed: Estimate['basis']['bodyFatUsed'] = null;
  if (bf !== null) {
    if (!isObj(bf) || !isNum(bf.pct) || !isDate(bf.date) || !isNum(bf.ageDays)) {
      throw new BodyLoadError();
    }
    bodyFatUsed = { pct: bf.pct, date: bf.date, ageDays: bf.ageDays };
  }
  return {
    daily: {
      rest: parseDay(daily.rest),
      ...(daily.training === undefined ? {} : { training: parseDay(daily.training) }),
    },
    bmr: {
      min: bmr.min,
      max: bmr.max,
      methods: (bmr.methods as unknown[]).map((m) =>
        oneOf(['msj', 'tenHaaf', 'cunningham'] as const satisfies readonly BmrMethod[], m),
      ),
    },
    basis: {
      weightKg: basis.weightKg,
      weightDate: basis.weightDate,
      bodyFatUsed,
      ageYears: basis.ageYears,
      pal: pair(basis.pal),
      proteinGPerKg: pair(basis.proteinGPerKg),
      trainingDaysPerWeek: basis.trainingDaysPerWeek,
    },
    flags: (raw.flags as unknown[]).map((f): EstimateFlag => oneOf(ESTIMATE_FLAGS, f)),
    reviewKey: raw.reviewKey,
  };
}

export function parseEstimateView(body: unknown): EstimateView {
  if (!isObj(body)) throw new BodyLoadError();
  if (body.status === 'ok') return { status: 'ok', estimate: parseEstimate(body.estimate) };
  if (body.status === 'unavailable') return { status: 'unavailable' };
  if (body.status === 'needsInput' && Array.isArray(body.missing)) {
    return {
      status: 'needsInput',
      missing: (body.missing as unknown[]).map((m) => oneOf(['profile', 'weight'] as const, m)),
    };
  }
  throw new BodyLoadError();
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createBodyApi(fetchImpl: FetchLike = (url, init) => fetch(url, init)): BodyApi {
  async function send(method: string, path: string, body?: unknown): Promise<Response | 'network'> {
    try {
      return await fetchImpl(`/api/me/${path}`, {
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
  const json = async (res: Response): Promise<unknown> => {
    try {
      return (await res.json()) as unknown;
    } catch {
      return undefined;
    }
  };

  async function read<T>(path: string, parse: (b: unknown) => T): Promise<T> {
    const res = await send('GET', path);
    if (res === 'network') throw new BodyLoadError();
    if (res.status !== 200) {
      await res.text().catch(() => undefined);
      throw new BodyLoadError(res.status);
    }
    return parse(await json(res));
  }

  async function write(method: string, path: string, body?: unknown): Promise<WriteResult> {
    const res = await send(method, path, body);
    if (res === 'network') return { ok: false, error: 'network', issues: [] };
    if (res.ok) {
      await res.text().catch(() => undefined);
      return { ok: true };
    }
    const b = await json(res);
    const issues: ApiIssue[] = [];
    if (res.status === 400 && isObj(b) && Array.isArray(b.issues)) {
      for (const i of b.issues as unknown[]) {
        if (isObj(i) && typeof i.code === 'string' && typeof i.path === 'string') {
          const params: Record<string, number> = {};
          if (isObj(i.params)) {
            for (const [k, v] of Object.entries(i.params)) if (isNum(v)) params[k] = v;
          }
          issues.push({ code: i.code, path: i.path, params });
        }
      }
    }
    return { ok: false, error: { status: res.status }, issues };
  }

  return {
    list: (before) =>
      read(
        before === undefined ? 'measurements' : `measurements?before=${encodeURIComponent(before)}`,
        parseEntries,
      ),
    get: (date) => read(`measurements/${encodeURIComponent(date)}`, parseEntryOrNull),
    save: (date, input) => write('PUT', `measurements/${encodeURIComponent(date)}`, input),
    remove: (date) => write('DELETE', `measurements/${encodeURIComponent(date)}`),
    getProfile: () => read('estimate-profile', parseProfile),
    saveProfile: (p) => write('PUT', 'estimate-profile', p),
    getEstimate: () => read('estimates', parseEstimateView),
    getTargets: () => read('estimates/targets', parseTargets),
    setReview: (confirmed) => write('POST', 'estimates/review', { confirmed }),
  };
}
