/**
 * Generate the shared list from the week (spec 042c, ADR-091). The only path where every member's
 * stored week reaches the shopping list: the trusted `sdb.weekPlanning.groceryInput` reads the
 * household doc and each member's person doc, the pure domain (`buildWeekList`, anonymous by
 * construction) turns them into lines, and `mergeGenerated` keeps the household's flags. Only those
 * anonymous lines and an opaque source stamp are stored; the inputs never leave this function.
 */
import {
  addDays,
  bankIdOf,
  buildWeekList,
  type IsoDate,
  isIsoDate,
  mergeGenerated,
  type RecipeContent,
  validateRecipe,
  weekStart,
} from '@prato/domain';
import type { ScopedDb } from '../db/scoped.ts';
import { foodReference } from '../foods/catalog.ts';
import { indexOf, loadRows } from '../products/usage.ts';
import { productReference } from '../products/reference.ts';
import type { PreparedRecipe } from '../recipes/store.ts';

export type GenerateOutcome =
  { readonly ok: true } | { readonly ok: false; readonly code: 'WEEK_OUT_OF_RANGE' | 'LIST_STALE' };

export interface GenerateDeps {
  /** The household's "today" (Europe/Lisbon). */
  readonly today: IsoDate;
  /** Wall clock in epoch ms (register times of lines whose `checked` is reset). */
  readonly now: number;
  readonly newId: () => string;
  /** Bank ideas a stored week may reference (`bank:<id>`), resolved without the database. */
  readonly bank?: ReadonlyMap<string, PreparedRecipe>;
}

/** Household recipes by id (archived included), only those that still validate. */
async function recipesOf(
  sdb: ScopedDb,
  allIds: readonly string[],
  bank: ReadonlyMap<string, PreparedRecipe>,
): Promise<Map<string, RecipeContent>> {
  const out = new Map<string, RecipeContent>();
  const ids: string[] = [];
  for (const id of allIds) {
    const bankId = bankIdOf(id);
    if (bankId === null) ids.push(id);
    else {
      const p = bank.get(bankId);
      if (p) out.set(id, p.content);
    }
  }
  if (ids.length === 0) return out;
  const rows = await sdb.shared.select('recipe', { where: (t, o) => o.inArray(t.id, ids) });
  const { foods } = foodReference();
  for (const r of rows)
    if (validateRecipe(r.content, foods).ok) out.set(r.id, r.content as RecipeContent);
  return out;
}

export async function generateList(
  sdb: ScopedDb,
  start: string,
  expectRev: number | null,
  deps: GenerateDeps,
): Promise<GenerateOutcome> {
  const thisWeek = weekStart(deps.today);
  if (!isIsoDate(start) || (start !== thisWeek && start !== addDays(thisWeek, 7)))
    return { ok: false, code: 'WEEK_OUT_OF_RANGE' };

  const input = await sdb.weekPlanning.groceryInput(start);
  const week = input.week;
  const ids = week
    ? [
        ...new Set(
          [...week.meals, ...week.personalMeals]
            .map((m) => m.recipeId)
            .filter((id): id is string => id !== null),
        ),
      ]
    : [];
  const recipes = await recipesOf(sdb, ids, deps.bank ?? new Map());
  const index = indexOf(await loadRows(sdb));
  const { lines } = buildWeekList({
    week: week
      ? {
          meals: week.meals,
          servings: week.servings,
          personalMeals: week.personalMeals,
          guests: week.guests,
          recipes,
        }
      : null,
    index,
    foods: productReference().foods,
    from: deps.today,
    start,
  });
  // Every generated line comes from a meal or the recurring schedule (the stored CHECK).
  const stored = lines.filter((l) => l.origins.length > 0);

  const r = await sdb.shopping.generate(
    start,
    expectRev,
    (old) => mergeGenerated(old, stored, { now: deps.now, start, newId: deps.newId }),
    { sourceStamp: input.stamp, at: new Date(deps.now) },
  );
  return r.ok ? { ok: true } : { ok: false, code: 'LIST_STALE' };
}
