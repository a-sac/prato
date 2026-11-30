import { normaliseName } from './normalise';
import type { CatalogEntry, FoodIssue } from './types';

export interface GroupLike {
  readonly id: string;
  readonly equivalents: readonly { readonly food: string; readonly foodId?: string }[];
}

export interface Coverage {
  readonly total: number;
  readonly mapped: number;
  readonly unmappedPaths: readonly string[];
}

export interface MatchResult<G> {
  readonly groups: readonly G[];
  readonly issues: readonly FoodIssue<'unknownFoodId'>[];
  readonly coverage: Coverage;
}

/** Normalised name/alias to the set of catalog ids that carry it. Shared by plan and recipe mapping. */
export function buildNameIndex(
  catalog: readonly Pick<CatalogEntry, 'id' | 'name' | 'aliases'>[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const index = new Map<string, Set<string>>();
  for (const c of catalog) {
    for (const text of [c.name, ...c.aliases]) {
      const key = normaliseName(text);
      const set = index.get(key) ?? new Set<string>();
      set.add(c.id);
      index.set(key, set);
    }
  }
  return index;
}

/** The single catalog id a name maps to, or undefined when it has no match or an ambiguous one. */
export function uniqueHit(
  index: ReadonlyMap<string, ReadonlySet<string>>,
  name: string,
): string | undefined {
  const hits = index.get(normaliseName(name));
  const [only] = hits?.size === 1 ? [...hits] : [];
  return only;
}

/**
 * Sets `foodId` where the normalised food text equals exactly one catalog name or alias.
 * Never changes anything else (plan authority). Issues and coverage hold only codes, paths and counts.
 */
export function matchEquivalents<G extends GroupLike>(
  groups: readonly G[],
  catalog: readonly Pick<CatalogEntry, 'id' | 'name' | 'aliases'>[],
): MatchResult<G> {
  const known = new Set(catalog.map((c) => c.id));
  const index = buildNameIndex(catalog);
  const issues: FoodIssue<'unknownFoodId'>[] = [];
  const unmappedPaths: string[] = [];
  let total = 0;
  let mapped = 0;
  const out = groups.map((g, gi) => ({
    ...g,
    equivalents: g.equivalents.map((e, ei) => {
      total += 1;
      const path = `groups[${String(gi)}].equivalents[${String(ei)}]`;
      if (e.foodId !== undefined) {
        if (known.has(e.foodId)) mapped += 1;
        else {
          issues.push({ code: 'unknownFoodId', path });
          unmappedPaths.push(path);
        }
        return e;
      }
      const only = uniqueHit(index, e.food);
      if (only === undefined) {
        unmappedPaths.push(path);
        return e;
      }
      mapped += 1;
      return { ...e, foodId: only };
    }),
  })) as unknown as G[];
  return { groups: out, issues, coverage: { total, mapped, unmappedPaths } };
}
