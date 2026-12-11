/**
 * Read side of the `recipes` MCP tool (spec 035a3, AC8/AC9). Pure: search over a household's
 * unarchived recipes, a paged brief under a byte budget, and the `get` brief. Recipe text appears
 * only as the names and content the caller stored; `<` and `>` are escaped like every `recipes`
 * response (`escapeTags`).
 */
import { normaliseName } from '../foods/normalise';
import { SENSITIVITIES, type Sensitivity } from '../sensitivities';
import { recipeContains } from './allergens';
import { toRecipeInput } from './input';
import { escapeTags } from './mcp-digest';
import { PROTEIN_TAG } from './pool';
import { DERIVED_PROTEIN_TAGS, RECIPE_TAGS, type RecipeContent, type RecipeFoods } from './types';

/** Rendered brief page budget: ≤ 610 bytes is ≤ 793 tokens by construction (spec AC8). */
export const BRIEF_SEARCH_BYTES = 610;
/** Items per `detail: "full"` page. */
export const FULL_SEARCH_PAGE = 25;

export interface RecipeRowLike {
  readonly nameKey: string;
  readonly content: RecipeContent;
}

/** UTF-8 length of a JS string (lone surrogates count 3, as `JSON.stringify` escapes them to 6). */
export function utf8Bytes(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

const SEARCH_TAGS: readonly string[] = [...RECIPE_TAGS, ...DERIVED_PROTEIN_TAGS];
export const isSearchTag = (tag: string): boolean => SEARCH_TAGS.includes(tag);

function hasTag(c: RecipeContent, tag: string): boolean {
  return (c.tags as readonly string[]).includes(tag) || PROTEIN_TAG[c.protein] === tag;
}

/**
 * Matches in display order: name matches first, then ingredient-only matches, each by name key.
 * `query` is matched on its `normaliseName` as a substring (accent and case insensitive).
 */
export function searchRecipes<R extends RecipeRowLike>(
  rows: readonly R[],
  opts: { readonly query?: string; readonly tag?: string },
): R[] {
  const q = opts.query === undefined ? '' : normaliseName(opts.query);
  const byKey = (a: R, b: R): number =>
    a.nameKey < b.nameKey ? -1 : a.nameKey > b.nameKey ? 1 : 0;
  const tagged = rows
    .filter((r) => opts.tag === undefined || hasTag(r.content, opts.tag))
    .sort(byKey);
  if (q === '') return tagged;
  const byName: R[] = [];
  const byIngredient: R[] = [];
  for (const r of tagged) {
    if (r.nameKey.includes(q)) byName.push(r);
    else if (r.content.ingredients.some((i) => normaliseName(i.name).includes(q)))
      byIngredient.push(r);
  }
  return [...byName, ...byIngredient];
}

const containsOf = (c: RecipeContent, foods: RecipeFoods): readonly Sensitivity[] =>
  // Unknown foods read as every allergen (fail closed), as everywhere else.
  recipeContains(c, foods) ?? [...SENSITIVITIES];

const render = (body: unknown): string => escapeTags(JSON.stringify(body));

/**
 * One page of matches from `offset`, rendered. Brief: items are added in order while the rendered
 * page stays within `BRIEF_SEARCH_BYTES`; a single item always fits. Full: up to 25 items.
 */
export function searchPage(
  matches: readonly RecipeRowLike[],
  offset: number,
  detail: 'brief' | 'full',
  foods: RecipeFoods,
): string {
  const total = matches.length;
  const page = (n: number): string => {
    const slice = matches.slice(offset, offset + n);
    const items =
      detail === 'full'
        ? slice.map(({ content: c }) => ({
            name: c.name,
            totalMinutes: c.totalMinutes,
            effort: c.effort,
            meals: c.meals,
            tags: c.tags,
            contains: containsOf(c, foods),
          }))
        : slice.map(({ content: c }) => [c.name, c.totalMinutes]);
    const end = offset + slice.length;
    return render({ v: 1, total, from: offset, ...(end < total ? { next: end } : {}), items });
  };
  const avail = Math.max(0, total - offset);
  if (detail === 'full') return page(Math.min(FULL_SEARCH_PAGE, avail));
  let best = page(Math.min(1, avail));
  for (let n = 2; n <= avail; n++) {
    const next = page(n);
    if (utf8Bytes(next) > BRIEF_SEARCH_BYTES) break;
    best = next;
  }
  return best;
}

/** The `get` result: counts and derived allergens; `full` adds the content in input form. */
export function recipeBrief(content: RecipeContent, foods: RecipeFoods, full = false) {
  const c = content;
  return {
    v: 1 as const,
    name: c.name,
    servings: c.servings,
    meals: c.meals,
    totalMinutes: c.totalMinutes,
    activeMinutes: c.activeMinutes,
    effort: c.effort,
    protein: c.protein,
    tags: c.tags,
    contains: containsOf(c, foods),
    counts: {
      ingredients: c.ingredients.length,
      unlinked: c.ingredients.filter((i) => i.foodId === undefined).length,
      steps: c.steps.length,
    },
    bimby: c.bimby !== undefined,
    ...(full ? { content: toRecipeInput(c, foods) } : {}),
  };
}
