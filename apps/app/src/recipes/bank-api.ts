/**
 * Recipe bank adapter (spec 027c): the only place that knows `GET /api/recipe-bank[/:id]` and
 * `POST /api/recipes { fromBank }` (027b). Parsers are strict and fail closed (ADR-066): an unknown
 * vocabulary value is an error state, never a shorter list. Errors carry a status and a known code
 * only: server text is never rendered.
 */
import { RECIPE_EFFORTS, RECIPE_PROTEINS, RECIPE_TAGS, SENSITIVITIES } from '@prato/domain';
import type {
  RecipeContent,
  RecipeEffort,
  RecipeProtein,
  RecipeTag,
  Sensitivity,
} from '@prato/domain';
import {
  MEALS,
  RecipesLoadError,
  arr,
  bool,
  fail,
  isRecord,
  listOf,
  nonNeg,
  oneOf,
  parseContent,
  str,
} from './api.ts';

export interface BankSummary {
  id: string;
  name: string;
  meals: ('lunch' | 'dinner')[];
  tags: RecipeTag[];
  protein: RecipeProtein;
  totalMinutes: number;
  effort: RecipeEffort;
  hasBimby: boolean;
  contains: Sensitivity[];
  addedId: string | null;
}

export interface BankDetail {
  id: string;
  content: RecipeContent;
  derived: { contains: Sensitivity[] };
  addedId: string | null;
}

export type BankAddResult =
  | { ok: true; id: string }
  | {
      ok: false;
      error: 'network' | { status: number; code?: string | undefined; id?: string | undefined };
    };

export interface RecipeBankApi {
  /** `GET /api/recipe-bank`; throws on a network failure, a non-200 or a malformed body. */
  list(): Promise<BankSummary[]>;
  /** `GET /api/recipe-bank/:id`; `null` is a 404. */
  get(id: string): Promise<BankDetail | null>;
  /** `POST /api/recipes { fromBank }`; never throws. */
  add(bankId: string): Promise<BankAddResult>;
}

const nullableId = (v: unknown): string | null => (v === null ? null : str(v));

function parseSummary(v: unknown): BankSummary {
  if (!isRecord(v)) fail();
  return {
    id: str(v.id),
    name: str(v.name),
    meals: listOf(MEALS, v.meals),
    tags: listOf<RecipeTag>(RECIPE_TAGS, v.tags),
    protein: oneOf<RecipeProtein>(RECIPE_PROTEINS, v.protein),
    totalMinutes: nonNeg(v.totalMinutes),
    effort: oneOf<RecipeEffort>(RECIPE_EFFORTS, v.effort),
    hasBimby: bool(v.hasBimby),
    contains: listOf<Sensitivity>(SENSITIVITIES, v.contains),
    addedId: nullableId(v.addedId),
  };
}

/** Strict `GET /api/recipe-bank` parser. Throws `RecipesParseError`. */
export function parseBankList(body: unknown): BankSummary[] {
  if (!isRecord(body)) return fail();
  return arr(body.items).map(parseSummary);
}

/** Strict `GET /api/recipe-bank/:id` parser. Throws `RecipesParseError`. */
export function parseBankDetail(body: unknown): BankDetail {
  if (!isRecord(body) || !isRecord(body.recipe)) return fail();
  const r = body.recipe;
  if (!isRecord(r.derived)) return fail();
  return {
    id: str(r.id),
    content: parseContent(r.content),
    derived: { contains: listOf<Sensitivity>(SENSITIVITIES, r.derived.contains) },
    addedId: nullableId(r.addedId),
  };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createRecipeBankApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): RecipeBankApi {
  async function get(url: string): Promise<Response> {
    try {
      return await fetchImpl(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
    } catch {
      throw new RecipesLoadError(0);
    }
  }
  async function json(res: Response): Promise<unknown> {
    try {
      return (await res.json()) as unknown;
    } catch {
      return fail();
    }
  }
  return {
    async list() {
      const res = await get('/api/recipe-bank');
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new RecipesLoadError(res.status);
      }
      return parseBankList(await json(res));
    },
    async get(id) {
      const res = await get(`/api/recipe-bank/${encodeURIComponent(id)}`);
      if (res.status === 404) {
        await res.text().catch(() => undefined);
        return null;
      }
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new RecipesLoadError(res.status);
      }
      return parseBankDetail(await json(res));
    },
    async add(bankId) {
      let res: Response;
      try {
        res = await fetchImpl('/api/recipes', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ fromBank: bankId }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      let rec: Record<string, unknown> = {};
      try {
        const parsed = (await res.json()) as unknown;
        if (isRecord(parsed)) rec = parsed;
      } catch {
        // no usable body
      }
      if (res.status === 201 && typeof rec.id === 'string') return { ok: true, id: rec.id };
      return {
        ok: false,
        error: {
          status: res.status,
          code: typeof rec.code === 'string' ? rec.code : undefined,
          id: typeof rec.id === 'string' ? rec.id : undefined,
        },
      };
    },
  };
}
