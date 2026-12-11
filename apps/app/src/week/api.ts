/**
 * Week adapter (spec 033c): the only place that knows `/api/weeks/:start` (033b contract). Built
 * ahead of the server (build order, 2026-12-07): request and response shapes follow the spec
 * exactly and the parser is strict and fails closed, so any drift fails loudly when 033b lands.
 * Errors carry a status and a documented code only: server text is never rendered.
 */
import { PERSONAL_SLOTS, SHARED_WHY, UNFILLED_CODES } from '@prato/domain';
import type { PersonalSlot, SharedWhy, UnfilledCode } from '@prato/domain';

export const WEEK_STATUS = ['proposta', 'aprovada'] as const;
export type WeekStatus = (typeof WEEK_STATUS)[number];

export const WEEK_ERROR_CODES = [
  'WEEK_OUT_OF_RANGE',
  'WEEK_NOT_FOUND',
  'MEAL_NOT_FOUND',
  'WEEK_STALE',
  'NO_RECIPES',
  'NOT_AN_OPTION',
  'INVALID_BODY',
] as const;
export type WeekErrorCode = (typeof WEEK_ERROR_CODES)[number];

export interface WeekMember {
  id: string;
  displayName: string;
  isSelf: boolean;
  approved: boolean;
}

export type CellKind = 'shared' | 'individual' | 'lunchbox';
export type MealName = 'lunch' | 'dinner';

/**
 * A 030 cell projected for the viewer. Another member's individual or lunch-box cell whose meal
 * name is not shared arrives with `recipeId: null`, no `unfilled` and no `why`: it is "hidden".
 */
export interface WeekCell {
  key: string;
  date: string;
  meal: MealName;
  kind: CellKind;
  eaters: string[];
  recipeId: string | null;
  leftoverOf: string | null;
  cooksFor: string[];
  why: SharedWhy[];
  unfilled?: UnfilledCode;
}

export interface PersonalSlotMeal {
  key: string;
  date: string;
  slot: PersonalSlot;
  recipeId: string | null;
  foodIds: string[];
  unfilled?: 'noEligibleRecipe';
}

export interface WeekView {
  start: string;
  rev: number;
  status: WeekStatus;
  members: WeekMember[];
  listReady: boolean;
  drift: boolean;
  relaxed: boolean;
  recipes: Record<string, { name: string; totalMinutes: number }>;
  meals: WeekCell[];
  mine: { meals: PersonalSlotMeal[] };
}

export type WeekError = 'network' | { status: number; code?: WeekErrorCode | undefined };
export type WeekResult = { ok: true; week: WeekView | null } | { ok: false; error: WeekError };

export interface WeekApi {
  /** `GET /api/weeks/:start`; `null` = no week yet. Throws on a network failure, non-200 or malformed body. */
  get(start: string): Promise<WeekView | null>;
  /** `POST /api/weeks/:start/generate { rev }` (`null` = first generation); never throws. */
  generate(start: string, rev: number | null): Promise<WeekResult>;
  /** `POST /api/weeks/:start/approve { rev, approved }`; never throws. */
  approve(start: string, rev: number, approved: boolean): Promise<WeekResult>;
}

export class WeekParseError extends Error {
  override readonly name = 'WeekParseError';
  constructor() {
    super('week_malformed');
  }
}

/** `status` 0 = network. */
export class WeekLoadError extends Error {
  override readonly name = 'WeekLoadError';
  constructor(readonly status: number) {
    super('week_unavailable');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function fail(): never {
  throw new WeekParseError();
}

const str = (v: unknown): string => (typeof v === 'string' ? v : fail());
const bool = (v: unknown): boolean => (typeof v === 'boolean' ? v : fail());
const nonNeg = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fail();
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : fail());
function oneOf<T extends string>(values: readonly T[], v: unknown): T {
  return (values as readonly unknown[]).includes(v) ? (v as T) : fail();
}
const strings = (v: unknown): string[] => arr(v).map(str);
const date = (v: unknown): string => {
  const s = str(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fail();
};

function parseMember(v: unknown): WeekMember {
  if (!isRecord(v)) fail();
  return {
    id: str(v.id),
    displayName: str(v.displayName),
    isSelf: bool(v.isSelf),
    approved: bool(v.approved),
  };
}

function parseCell(v: unknown): WeekCell {
  if (!isRecord(v)) fail();
  return {
    key: str(v.key),
    date: date(v.date),
    meal: oneOf<MealName>(['lunch', 'dinner'], v.meal),
    kind: oneOf<CellKind>(['shared', 'individual', 'lunchbox'], v.kind),
    eaters: strings(v.eaters),
    recipeId: v.recipeId === null || v.recipeId === undefined ? null : str(v.recipeId),
    leftoverOf: v.leftoverOf === null || v.leftoverOf === undefined ? null : str(v.leftoverOf),
    cooksFor: v.cooksFor === undefined ? [] : strings(v.cooksFor),
    why: v.why === undefined ? [] : arr(v.why).map((w) => oneOf<SharedWhy>(SHARED_WHY, w)),
    ...(v.unfilled === undefined
      ? {}
      : { unfilled: oneOf<UnfilledCode>(UNFILLED_CODES, v.unfilled) }),
  };
}

function parsePersonal(v: unknown): PersonalSlotMeal {
  if (!isRecord(v)) fail();
  return {
    key: str(v.key),
    date: date(v.date),
    slot: oneOf<PersonalSlot>(PERSONAL_SLOTS, v.slot),
    recipeId: v.recipeId === null || v.recipeId === undefined ? null : str(v.recipeId),
    foodIds: v.foodIds === undefined ? [] : strings(v.foodIds),
    ...(v.unfilled === undefined
      ? {}
      : { unfilled: oneOf(['noEligibleRecipe'] as const, v.unfilled) }),
  };
}

/** Strict `GET`/`generate` body parser: `{ week: null }` or `{ week: {...} }`. */
export function parseWeekBody(body: unknown): WeekView | null {
  if (!isRecord(body)) fail();
  const w = body.week;
  if (w === null) return null;
  if (!isRecord(w) || !isRecord(w.recipes) || !isRecord(w.mine)) return fail();
  const recipes: WeekView['recipes'] = {};
  for (const [id, r] of Object.entries(w.recipes)) {
    if (!isRecord(r)) fail();
    recipes[id] = { name: str(r.name), totalMinutes: nonNeg(r.totalMinutes) };
  }
  return {
    start: date(w.start),
    rev: nonNeg(w.rev),
    status: oneOf<WeekStatus>(WEEK_STATUS, w.status),
    members: arr(w.members).map(parseMember),
    listReady: bool(w.listReady),
    drift: bool(w.drift),
    relaxed: bool(w.relaxed),
    recipes,
    meals: arr(w.meals).map(parseCell),
    mine: { meals: arr(w.mine.meals).map(parsePersonal) },
  };
}

/**
 * TEMPORARY (033b): until the endpoint exists, a 404 without a documented error code reads as
 * "no week yet". Remove this flag and the `/api/weeks/:start` e2e allowlist entry in fixtures.ts
 * in 033c1, with the Semana e2e (tracked in the 033c1 backlog row).
 */
const ENDPOINT_NOT_DEPLOYED_READS_EMPTY = Boolean(1);

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createWeekApi(fetchImpl: FetchLike = (url, init) => fetch(url, init)): WeekApi {
  const url = (start: string, tail = '') => `/api/weeks/${encodeURIComponent(start)}${tail}`;

  async function post(path: string, body: unknown): Promise<WeekResult> {
    let res: Response;
    try {
      res = await fetchImpl(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, error: 'network' };
    }
    let json: unknown;
    try {
      json = (await res.json()) as unknown;
    } catch {
      json = undefined;
    }
    if (res.status === 200 || res.status === 201) {
      try {
        return { ok: true, week: json === undefined ? null : parseWeekBody(json) };
      } catch {
        return { ok: false, error: { status: res.status } };
      }
    }
    const code = isRecord(json) ? json.code : undefined;
    return {
      ok: false,
      error: {
        status: res.status,
        code: (WEEK_ERROR_CODES as readonly unknown[]).includes(code)
          ? (code as WeekErrorCode)
          : undefined,
      },
    };
  }

  return {
    async get(start) {
      let res: Response;
      try {
        res = await fetchImpl(url(start), {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new WeekLoadError(0);
      }
      if (res.status === 404) {
        const text = await res.text().catch(() => '');
        let code: unknown;
        try {
          const parsed = JSON.parse(text) as unknown;
          code = isRecord(parsed) ? parsed.code : undefined;
        } catch {
          code = undefined;
        }
        if (code === 'WEEK_NOT_FOUND') return null;
        // Only a body without a documented code (endpoint not deployed yet) reads as "no week yet".
        if (
          ENDPOINT_NOT_DEPLOYED_READS_EMPTY &&
          !(WEEK_ERROR_CODES as readonly unknown[]).includes(code)
        )
          return null;
        throw new WeekLoadError(404);
      }
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new WeekLoadError(res.status);
      }
      let json: unknown;
      try {
        json = (await res.json()) as unknown;
      } catch {
        return fail();
      }
      return parseWeekBody(json);
    },
    generate: (start, rev) => post(url(start, '/generate'), { rev }),
    approve: (start, rev, approved) => post(url(start, '/approve'), { rev, approved }),
  };
}
