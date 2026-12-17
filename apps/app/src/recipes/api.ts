/**
 * Recipes adapter (spec 026b): the only place that knows `GET /api/recipes` and
 * `GET /api/recipes/:id` (026a). The router context carries a `RecipesApi`, so tests pass a fake.
 * Parsers are strict and fail closed: they keep exactly the documented keys and throw on any
 * malformed value or any value outside the domain vocabularies (an unknown allergen is an error
 * state, never a shorter "Contém" list). Errors carry a status only: server text is never rendered.
 */
import {
  EQUIPMENT,
  INGREDIENT_UNITS,
  RECIPE_ERROR_CODES,
  RECIPE_EFFORTS,
  RECIPE_PROTEINS,
  RECIPE_TAGS,
  SENSITIVITIES,
} from '@prato/domain';
import type {
  Equipment,
  Ingredient,
  Issue,
  IngredientUnit,
  RecipeContent,
  RecipeEffort,
  RecipeProtein,
  RecipeTag,
  Sensitivity,
} from '@prato/domain';

export interface RecipeSummary {
  id: string;
  name: string;
  tags: RecipeTag[];
  totalMinutes: number;
  effort: RecipeEffort;
  hasBimby: boolean;
  origin: string;
  rev: number;
}

export interface RecipeDetail {
  id: string;
  rev: number;
  origin: string;
  archived: boolean;
  content: RecipeContent;
  derived: { contains: Sensitivity[] };
}

export interface RecipesApi {
  /** `GET /api/recipes`; throws on a network failure, a non-200 or a malformed body. */
  list(): Promise<RecipeSummary[]>;
  /** `GET /api/recipes/:id`; `null` is a 404 (unknown, malformed or another household's id). */
  get(id: string): Promise<RecipeDetail | null>;
  /** `POST /api/recipes` (026c): the body is exactly `{ content }`; never throws. */
  create(content: unknown): Promise<SaveResult>;
  /** `PUT /api/recipes/:id` (026e): the body is exactly `{ content, rev }`; never throws. */
  update(id: string, content: unknown, rev: number): Promise<UpdateResult>;
  /** `DELETE /api/recipes/:id` (026d): no body; 204 is ok (also when already archived); never throws. */
  archive(id: string): Promise<ArchiveResult>;
  /** `POST /api/recipes/:id/restore` (026d): no body; `200 { rev }` is ok; never throws. */
  restore(id: string): Promise<RestoreResult>;
}

/** `network` = the request did not complete. `issues` are parsed strictly or dropped. */
export type RecipeSaveError =
  'network' | { status: number; code?: string | undefined; issues?: Issue[] | undefined };

export type SaveResult =
  { ok: true; id: string; rev: number } | { ok: false; error: RecipeSaveError };

export type UpdateResult = { ok: true; rev: number } | { ok: false; error: RecipeSaveError };

export type ArchiveResult = { ok: true } | { ok: false; error: RecipeSaveError };

export type RestoreResult = { ok: true; rev: number } | { ok: false; error: RecipeSaveError };

export class RecipesParseError extends Error {
  override readonly name = 'RecipesParseError';
  constructor() {
    super('recipes_malformed');
  }
}

/** `status` 0 = network. */
export class RecipesLoadError extends Error {
  override readonly name = 'RecipesLoadError';
  constructor(readonly status: number) {
    super('recipes_unavailable');
  }
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function fail(): never {
  throw new RecipesParseError();
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : fail());
export const bool = (v: unknown): boolean => (typeof v === 'boolean' ? v : fail());
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : fail());
export const nonNeg = (v: unknown): number => {
  const n = num(v);
  return n >= 0 ? n : fail();
};
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : fail());
export function oneOf<T extends string>(values: readonly T[], v: unknown): T {
  return (values as readonly unknown[]).includes(v) ? (v as T) : fail();
}
export const listOf = <T extends string>(values: readonly T[], v: unknown): T[] =>
  arr(v).map((x) => oneOf(values, x));

export const MEALS = ['lunch', 'dinner'] as const;

function parseIngredient(v: unknown): Ingredient {
  if (!isRecord(v)) fail();
  return {
    key: str(v.key),
    name: str(v.name),
    qty: v.qty === null ? null : nonNeg(v.qty),
    unit: oneOf<IngredientUnit>(INGREDIENT_UNITS, v.unit),
    ...(v.foodId === undefined ? {} : { foodId: str(v.foodId) }),
    ...(v.gramsEach === undefined ? {} : { gramsEach: nonNeg(v.gramsEach) }),
    ...(v.contains === undefined ? {} : { contains: listOf(SENSITIVITIES, v.contains) }),
  };
}

export function parseContent(v: unknown): RecipeContent {
  if (!isRecord(v)) fail();
  if (v.v !== 1) fail();
  let bimby: RecipeContent['bimby'];
  if (v.bimby !== undefined) {
    const b = v.bimby;
    if (!isRecord(b)) fail();
    bimby = {
      steps: arr(b.steps).map(str),
      totalMinutes: nonNeg(b.totalMinutes),
      activeMinutes: nonNeg(b.activeMinutes),
    };
  }
  let source: RecipeContent['source'];
  if (v.source !== undefined) {
    const s = v.source;
    if (!isRecord(s)) fail();
    source = { label: str(s.label), ...(s.url === undefined ? {} : { url: str(s.url) }) };
  }
  return {
    v: 1,
    name: str(v.name),
    servings: nonNeg(v.servings),
    meals: listOf(MEALS, v.meals),
    totalMinutes: nonNeg(v.totalMinutes),
    activeMinutes: nonNeg(v.activeMinutes),
    effort: oneOf<RecipeEffort>(RECIPE_EFFORTS, v.effort),
    equipment: listOf<Equipment>(EQUIPMENT, v.equipment),
    protein: oneOf<RecipeProtein>(RECIPE_PROTEINS, v.protein),
    tags: listOf<RecipeTag>(RECIPE_TAGS, v.tags),
    ingredients: arr(v.ingredients).map(parseIngredient),
    steps: arr(v.steps).map(str),
    ...(bimby ? { bimby } : {}),
    ...(v.notes === undefined ? {} : { notes: str(v.notes) }),
    ...(source ? { source } : {}),
  };
}

function parseSummary(v: unknown): RecipeSummary {
  if (!isRecord(v)) fail();
  return {
    id: str(v.id),
    name: str(v.name),
    tags: listOf<RecipeTag>(RECIPE_TAGS, v.tags),
    totalMinutes: nonNeg(v.totalMinutes),
    effort: oneOf<RecipeEffort>(RECIPE_EFFORTS, v.effort),
    hasBimby: bool(v.hasBimby),
    origin: str(v.origin),
    rev: num(v.rev),
  };
}

/** Strict `GET /api/recipes` parser. Throws `RecipesParseError`. */
export function parseRecipeList(body: unknown): RecipeSummary[] {
  if (!isRecord(body)) fail();
  return arr(body.items).map(parseSummary);
}

/** Strict `GET /api/recipes/:id` parser. Throws `RecipesParseError`. */
export function parseRecipeDetail(body: unknown): RecipeDetail {
  if (!isRecord(body) || !isRecord(body.recipe)) return fail();
  const r = body.recipe;
  if (!isRecord(r.derived)) fail();
  return {
    id: str(r.id),
    rev: num(r.rev),
    origin: str(r.origin),
    archived: bool(r.archived),
    content: parseContent(r.content),
    derived: { contains: listOf<Sensitivity>(SENSITIVITIES, r.derived.contains) },
  };
}

const ERROR_CODES: readonly string[] = RECIPE_ERROR_CODES;

/** Strict: every issue must be well formed, else none is kept (the screen then shows the generic failure). */
function parseIssues(v: unknown): Issue[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Issue[] = [];
  for (const x of v as unknown[]) {
    if (!isRecord(x) || typeof x.code !== 'string' || !ERROR_CODES.includes(x.code))
      return undefined;
    if (typeof x.path !== 'string') return undefined;
    let params: Record<string, number> | undefined;
    if (x.params !== undefined) {
      if (!isRecord(x.params)) return undefined;
      params = {};
      for (const [k, n] of Object.entries(x.params)) {
        if (typeof n !== 'number' || !Number.isFinite(n)) return undefined;
        params[k] = n;
      }
    }
    out.push(params ? { code: x.code, path: x.path, params } : { code: x.code, path: x.path });
  }
  return out;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createRecipesApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): RecipesApi {
  async function request(url: string): Promise<Response> {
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
  async function send(
    url: string,
    method: 'POST' | 'PUT' | 'DELETE',
    body?: unknown,
  ): Promise<'network' | { status: number; rec: Record<string, unknown> }> {
    let res: Response;
    try {
      res = await fetchImpl(url, {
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
    let parsed: unknown;
    try {
      parsed = (await res.json()) as unknown;
    } catch {
      parsed = undefined;
    }
    return { status: res.status, rec: isRecord(parsed) ? parsed : {} };
  }
  function errorOf(status: number, rec: Record<string, unknown>): RecipeSaveError {
    return {
      status,
      code: typeof rec.code === 'string' ? rec.code : undefined,
      issues: parseIssues(rec.issues),
    };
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
      const res = await request('/api/recipes');
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new RecipesLoadError(res.status);
      }
      return parseRecipeList(await json(res));
    },
    async get(id) {
      const res = await request(`/api/recipes/${encodeURIComponent(id)}`);
      if (res.status === 404) {
        await res.text().catch(() => undefined);
        return null;
      }
      if (res.status !== 200) {
        await res.text().catch(() => undefined);
        throw new RecipesLoadError(res.status);
      }
      return parseRecipeDetail(await json(res));
    },
    async create(content) {
      const sent = await send('/api/recipes', 'POST', { content });
      if (sent === 'network') return { ok: false, error: 'network' };
      const { status, rec } = sent;
      if (status === 201) {
        return typeof rec.id === 'string' && typeof rec.rev === 'number'
          ? { ok: true, id: rec.id, rev: rec.rev }
          : { ok: false, error: { status: 201 } };
      }
      return { ok: false, error: errorOf(status, rec) };
    },
    async update(id, content, rev) {
      const sent = await send(`/api/recipes/${encodeURIComponent(id)}`, 'PUT', { content, rev });
      if (sent === 'network') return { ok: false, error: 'network' };
      const { status, rec } = sent;
      if (status === 200) {
        return typeof rec.rev === 'number' && Number.isFinite(rec.rev)
          ? { ok: true, rev: rec.rev }
          : { ok: false, error: { status: 200 } };
      }
      return { ok: false, error: errorOf(status, rec) };
    },
    async archive(id) {
      const sent = await send(`/api/recipes/${encodeURIComponent(id)}`, 'DELETE');
      if (sent === 'network') return { ok: false, error: 'network' };
      const { status, rec } = sent;
      return status === 204 ? { ok: true } : { ok: false, error: errorOf(status, rec) };
    },
    async restore(id) {
      const sent = await send(`/api/recipes/${encodeURIComponent(id)}/restore`, 'POST');
      if (sent === 'network') return { ok: false, error: 'network' };
      const { status, rec } = sent;
      if (status === 200) {
        return typeof rec.rev === 'number' && Number.isFinite(rec.rev)
          ? { ok: true, rev: rec.rev }
          : { ok: false, error: { status: 200 } };
      }
      return { ok: false, error: errorOf(status, rec) };
    },
  };
}
