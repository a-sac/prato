/**
 * Week adapter (spec 033c): the only place that knows `/api/weeks/:start` (033b contract). Built
 * ahead of the server (build order, 2026-12-07): request and response shapes follow the spec
 * exactly and the parser is strict and fails closed, so any drift fails loudly when 033b lands.
 * Errors carry a status and a documented code only: server text is never rendered.
 */
import { BANK_RULES, PERSONAL_SLOTS, SHARED_WHY, UNFILLED_CODES } from '@prato/domain';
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
  'OTHERS_CELL',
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

/** Guests at one meal (036): household data, anonymous counts and an optional note. */
export interface WeekGuests {
  date: string;
  meal: MealName;
  adults: number;
  children: number;
  scale: number;
  label: string | null;
}

export interface WeekView {
  start: string;
  rev: number;
  status: WeekStatus;
  members: WeekMember[];
  listReady: boolean;
  drift: boolean;
  /** 032e: the week before changed the leftovers it planned for this week; regenerate. */
  carryDrift: boolean;
  relaxed: boolean;
  /** `bankId` only for a dish from "Ideias de receitas" not yet adopted (027f). */
  recipes: Record<string, { name: string; totalMinutes: number; bankId?: string; freezes?: true }>;
  /** The week's fridge days and freezer use (032c snapshot); absent on weeks stored before it. */
  leftoverRhythm?: { fridgeDays: number; useFreezer: boolean };
  meals: WeekCell[];
  /** 032e: origins of the carried leftovers in `meals` (cooks of the week before). */
  carried?: { key: string; date: string; meal: MealName }[];
  guests: WeekGuests[];
  mine: {
    meals: PersonalSlotMeal[];
    /** Keys of the viewer's own cells whose serving carries extra plan components ("Adaptado"). */
    adapted: string[];
    /** The viewer's own plan fit per meal key; empty without a plan. */
    fits: Record<string, PlanFit>;
  };
}

export const PLAN_FITS = ['within', 'outside', 'unverified'] as const;
export type PlanFit = (typeof PLAN_FITS)[number];

/** A swap option (spec 033d): a household recipe that already passed the server's gate. */
export interface SwapOption {
  id: string;
  name: string;
  totalMinutes: number;
}

export type OptionsResult = { ok: true; options: SwapOption[] } | { ok: false; error: WeekError };

export type WeekError = 'network' | { status: number; code?: WeekErrorCode | undefined };
export type WeekResult =
  | {
      ok: true;
      week: WeekView | null;
      /** Swap only (033d): the server will accept "Desfazer" (re-swap to the previous recipe). */
      undo?: boolean;
      /** Approve only (027f): how many ideas the approval copied into the household's recipes. */
      adopted?: number;
    }
  | { ok: false; error: WeekError };

/** `GET /api/weeks/sample` (028g AC15): next week's shared cells as names, nothing stored. */
export interface SampleWeek {
  start: string;
  /** Household members. */
  people: number;
  days: { date: string; meals: { meal: MealName; name: string | null }[] }[];
  /** Distinct household dishes on shared cells. */
  known: number;
  /** Distinct new dishes on shared cells. */
  new: number;
}
export type SampleBody = SampleWeek | { empty: true };

export interface WeekApi {
  /** `GET /api/weeks/sample`. Throws on a network failure, non-200 (incl. 429) or malformed body. */
  sample(): Promise<SampleBody>;
  /** `GET /api/weeks/:start`; `null` = no week yet. Throws on a network failure, non-200 or malformed body. */
  get(start: string): Promise<WeekView | null>;
  /** `POST /api/weeks/:start/generate { rev }` (`null` = first generation); never throws. */
  generate(start: string, rev: number | null): Promise<WeekResult>;
  /** `POST /api/weeks/:start/approve { rev, approved }`; never throws. */
  approve(start: string, rev: number, approved: boolean): Promise<WeekResult>;
  /** `GET /api/weeks/:start/meals/:key/options`; never throws. */
  options(start: string, key: string): Promise<OptionsResult>;
  /** `PATCH /api/weeks/:start/meals/:key { recipeId, rev }`; never throws. */
  swap(start: string, key: string, recipeId: string, rev: number): Promise<WeekResult>;
  /** `PUT /api/weeks/:start/meals/:key/guests { rev, guests }` (`null` removes); never throws. */
  setGuests(
    start: string,
    key: string,
    guests: Omit<WeekGuests, 'date' | 'meal'> | null,
    rev: number,
  ): Promise<WeekResult>;
}

export class WeekParseError extends Error {
  override readonly name = 'WeekParseError';
  constructor() {
    super('week_malformed');
  }
}

/** `status` 0 = network. `retryAfterS` is the 429 `retry-after` header, when it is a number. */
export class WeekLoadError extends Error {
  override readonly name = 'WeekLoadError';
  constructor(
    readonly status: number,
    readonly retryAfterS?: number,
  ) {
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

/** A bank id is a `BANK_RULES` slug; anything else fails closed (it is used in a link). */
const bankId = (v: unknown): string => {
  const s = str(v);
  return s.length <= BANK_RULES.idMax && BANK_RULES.idPattern.test(s) ? s : fail();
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

function parseCarried(v: unknown): { key: string; date: string; meal: MealName } {
  if (!isRecord(v)) fail();
  return {
    key: str(v.key),
    date: date(v.date),
    meal: oneOf<MealName>(['lunch', 'dinner'], v.meal),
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

function parseGuestEntry(v: unknown): WeekGuests {
  if (!isRecord(v)) fail();
  return {
    date: date(v.date),
    meal: oneOf<MealName>(['lunch', 'dinner'], v.meal),
    adults: nonNeg(v.adults),
    children: nonNeg(v.children),
    scale: nonNeg(v.scale),
    label: v.label === null || v.label === undefined ? null : str(v.label),
  };
}

function parseFits(v: unknown): Record<string, PlanFit> {
  if (v === undefined) return {};
  if (!isRecord(v)) fail();
  const out: Record<string, PlanFit> = {};
  for (const [k, x] of Object.entries(v)) out[k] = oneOf<PlanFit>(PLAN_FITS, x);
  return out;
}

/** Own household servings: only whether each carries components matters on Semana. */
function parseAdapted(v: unknown): string[] {
  if (v === undefined) return [];
  return arr(v).flatMap((s) => {
    if (!isRecord(s)) fail();
    const key = str(s.mealKey);
    return arr(s.components).length > 0 ? [key] : [];
  });
}

/** Strict options body parser: `{ options: [{ id, name, totalMinutes }] }`. */
export function parseOptionsBody(body: unknown): SwapOption[] {
  if (!isRecord(body)) fail();
  return arr(body.options).map((o) => {
    if (!isRecord(o)) fail();
    return { id: str(o.id), name: str(o.name), totalMinutes: nonNeg(o.totalMinutes) };
  });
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
    recipes[id] = {
      name: str(r.name),
      totalMinutes: nonNeg(r.totalMinutes),
      ...(r.bankId === undefined ? {} : { bankId: bankId(r.bankId) }),
      ...(r.freezes === true ? { freezes: true as const } : {}),
    };
  }
  return {
    start: date(w.start),
    rev: nonNeg(w.rev),
    status: oneOf<WeekStatus>(WEEK_STATUS, w.status),
    members: arr(w.members).map(parseMember),
    listReady: bool(w.listReady),
    drift: bool(w.drift),
    carryDrift: bool(w.carryDrift),
    relaxed: bool(w.relaxed),
    recipes,
    ...(isRecord(w.leftoverRhythm)
      ? {
          leftoverRhythm: {
            fridgeDays: nonNeg(w.leftoverRhythm.fridgeDays),
            useFreezer: bool(w.leftoverRhythm.useFreezer),
          },
        }
      : {}),
    meals: arr(w.meals).map(parseCell),
    ...(w.carried === undefined ? {} : { carried: arr(w.carried).map(parseCarried) }),
    guests: w.guests === undefined ? [] : arr(w.guests).map(parseGuestEntry),
    mine: {
      meals: arr(w.mine.meals).map(parsePersonal),
      adapted: parseAdapted(w.mine.servings),
      fits: parseFits(w.mine.fits),
    },
  };
}

/** Strict read of the sample body; only the known fields are kept. */
export function parseSampleBody(body: unknown): SampleBody {
  if (!isRecord(body)) fail();
  if (body.empty === true) return { empty: true };
  const count = (v: unknown) => (Number.isInteger(v) ? nonNeg(v) : fail());
  return {
    start: date(body.start),
    people: count(body.people),
    days: arr(body.days).map((d) => {
      if (!isRecord(d)) fail();
      return {
        date: date(d.date),
        meals: arr(d.meals).map((m) => {
          if (!isRecord(m)) fail();
          return {
            meal: oneOf<MealName>(['lunch', 'dinner'], m.meal),
            name: m.name === null ? null : str(m.name),
          };
        }),
      };
    }),
    known: count(body.known),
    new: count(body.new),
  };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createWeekApi(fetchImpl: FetchLike = (url, init) => fetch(url, init)): WeekApi {
  const url = (start: string, tail = '') => `/api/weeks/${encodeURIComponent(start)}${tail}`;

  const errorOf = (res: Response, json: unknown): WeekError => {
    const code = isRecord(json) ? json.code : undefined;
    return {
      status: res.status,
      code: (WEEK_ERROR_CODES as readonly unknown[]).includes(code)
        ? (code as WeekErrorCode)
        : undefined,
    };
  };

  async function send(
    method: 'POST' | 'PATCH' | 'PUT',
    path: string,
    body: unknown,
  ): Promise<WeekResult> {
    let res: Response;
    try {
      res = await fetchImpl(path, {
        method,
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
        const week = json === undefined ? null : parseWeekBody(json);
        if (method === 'PATCH')
          return { ok: true, week, undo: isRecord(json) && json.undo === true };
        const adopted = isRecord(json) ? json.adopted : undefined;
        if (typeof adopted === 'number' && Number.isInteger(adopted) && adopted >= 1)
          return { ok: true, week, adopted };
        return { ok: true, week };
      } catch {
        return { ok: false, error: { status: res.status } };
      }
    }
    return { ok: false, error: errorOf(res, json) };
  }
  const meal = (start: string, key: string, tail = '') =>
    url(start, `/meals/${encodeURIComponent(key)}${tail}`);

  return {
    async sample() {
      let res: Response;
      try {
        res = await fetchImpl('/api/weeks/sample', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        });
      } catch {
        throw new WeekLoadError(0);
      }
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        const retryAfter = Number(res.headers.get('retry-after') ?? Number.NaN);
        throw new WeekLoadError(
          res.status,
          res.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter
            : undefined,
        );
      }
      let json: unknown;
      try {
        json = (await res.json()) as unknown;
      } catch {
        return fail();
      }
      return parseSampleBody(json);
    },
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
    generate: (start, rev) => send('POST', url(start, '/generate'), { rev }),
    approve: (start, rev, approved) => send('POST', url(start, '/approve'), { rev, approved }),
    swap: (start, key, recipeId, rev) => send('PATCH', meal(start, key), { recipeId, rev }),
    setGuests: (start, key, guests, rev) =>
      send('PUT', meal(start, key, '/guests'), { rev, guests }),
    async options(start, key) {
      let res: Response;
      try {
        res = await fetchImpl(meal(start, key, '/options'), {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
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
      if (res.status !== 200) return { ok: false, error: errorOf(res, json) };
      try {
        return { ok: true, options: parseOptionsBody(json) };
      } catch {
        return { ok: false, error: { status: res.status } };
      }
    },
  };
}
