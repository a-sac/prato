import type { Sensitivity } from '../sensitivities';
import { recipeFoods } from '../recipes/allergens';
import { buildNameIndex, uniqueHit } from './mapping';
import { normaliseName } from './normalise';
import type { CatalogEntry } from './types';

/** What the editor offers: the catalog entry the server will link, and its allergens. */
export interface FoodSuggestion {
  readonly id: string;
  readonly name: string;
  readonly contains: readonly Sensitivity[];
}

interface Candidate extends FoodSuggestion {
  /** Normalised name. */
  readonly norm: string;
  /** Normalised name and aliases. */
  readonly texts: readonly string[];
}

export interface FoodSuggestIndex {
  readonly names: ReadonlyMap<string, ReadonlySet<string>>;
  readonly candidates: readonly Candidate[];
  readonly byId: ReadonlyMap<string, FoodSuggestion>;
}

/** Fewer characters than this never suggest anything. */
export const SUGGEST_MIN_CHARS = 2;

type Entry = Pick<CatalogEntry, 'id' | 'name' | 'aliases' | 'category' | 'densityGPerMl'>;

/**
 * Only entries whose own name is a unique hit are offered, so the name the editor fills in is a
 * name the server links to exactly that food. Entries with no allergen-map entry are left out
 * (fail closed, as `recipeFoods`).
 */
export function foodSuggestIndex(
  catalog: readonly Entry[],
  allergenMap: Readonly<Record<string, readonly Sensitivity[]>>,
): FoodSuggestIndex {
  const names = buildNameIndex(catalog);
  const foods = recipeFoods(catalog, allergenMap);
  const candidates: Candidate[] = [];
  const byId = new Map<string, FoodSuggestion>();
  for (const c of catalog) {
    const food = foods.get(c.id);
    if (food === undefined || uniqueHit(names, c.name) !== c.id || byId.has(c.id)) continue;
    const s: FoodSuggestion = { id: c.id, name: c.name, contains: food.contains };
    byId.set(c.id, s);
    candidates.push({
      ...s,
      norm: normaliseName(c.name),
      texts: [c.name, ...c.aliases].map(normaliseName),
    });
  }
  return { names, candidates, byId };
}

export const wordStart = (text: string, q: string): boolean => ` ${text}`.includes(` ${q}`);

/** Match tier of a normalised query: 0 exact (name or alias), 1 name prefix, 2 word prefix; else undefined. */
export function matchTier(
  norm: string,
  texts: readonly string[],
  q: string,
): 0 | 1 | 2 | undefined {
  if (texts.includes(q)) return 0;
  if (norm.startsWith(q)) return 1;
  return texts.some((x) => wordStart(x, q)) ? 2 : undefined;
}

/** Up to `limit` suggestions: exact, then name prefix, then other word prefix (name or alias). */
export function suggestFoods(
  index: FoodSuggestIndex,
  query: string,
  limit = 8,
): readonly FoodSuggestion[] {
  const q = normaliseName(query);
  if (q.length < SUGGEST_MIN_CHARS || limit <= 0) return [];
  const ranked: { c: Candidate; rank: number }[] = [];
  for (const c of index.candidates) {
    if (c.norm === q) ranked.push({ c, rank: 0 });
    else if (c.norm.startsWith(q)) ranked.push({ c, rank: 1 });
    else if (c.texts.some((x) => wordStart(x, q))) ranked.push({ c, rank: 2 });
  }
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      (a.c.norm < b.c.norm ? -1 : a.c.norm > b.c.norm ? 1 : 0) ||
      (a.c.id < b.c.id ? -1 : a.c.id > b.c.id ? 1 : 0),
  );
  return ranked.slice(0, limit).map(({ c }) => ({ id: c.id, name: c.name, contains: c.contains }));
}

/** The food the server will link for exactly this name (name or alias), if it is offered. */
export function catalogMatch(index: FoodSuggestIndex, name: string): FoodSuggestion | undefined {
  const id = uniqueHit(index.names, name);
  return id === undefined ? undefined : index.byId.get(id);
}

/** A linked food by id (edit rows that already carry a `foodId`). */
export function catalogFood(index: FoodSuggestIndex, id: string): FoodSuggestion | undefined {
  return index.byId.get(id);
}
