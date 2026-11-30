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

/**
 * Sets `foodId` where the normalised food text equals exactly one catalog name or alias.
 * Never changes anything else (plan authority). Issues and coverage hold only codes, paths and counts.
 */
export function matchEquivalents<G extends GroupLike>(
  groups: readonly G[],
  catalog: readonly Pick<CatalogEntry, 'id' | 'name' | 'aliases'>[],
): MatchResult<G> {
  const known = new Set(catalog.map((c) => c.id));
  const index = new Map<string, Set<string>>();
  for (const c of catalog) {
    for (const text of [c.name, ...c.aliases]) {
      const key = normaliseName(text);
      const set = index.get(key) ?? new Set<string>();
      set.add(c.id);
      index.set(key, set);
    }
  }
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
      const hits = index.get(normaliseName(e.food));
      const [only] = hits?.size === 1 ? [...hits] : [];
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
