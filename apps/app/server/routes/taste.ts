/**
 * `/api/me/taste` (spec 028e AC12, ADR-110): the caller's own taste deck. App-only (no MCP tool).
 * Behind `requireSession` + `requireScope`; the caller's prefs come only from `sdb.own` (through
 * `ownFoodPrefs`), the household's recipes from `sdb.shared` and the ideas from the public bank, so
 * the deck never depends on the other member's prefs and no route takes a person id. Hard hits are
 * judged on the caller's own eater only. Rating is the prefs `rate` op. `no-store`.
 */
import {
  bankCandidates,
  bankRef,
  type DeckSource,
  deckCards,
  eaterFromPrefs,
  recipePool,
  type RecipeContent,
} from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import type { FoodReference } from '../foods/catalog.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { ownFoodPrefs, StoredPrefsInvalid } from '../prefs/store.ts';
import type { PreparedRecipe } from '../recipes/store.ts';

export interface TasteDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  reference: () => FoodReference;
  /** The recipe bank as a household copy would store it (027e); an empty map means no ideas. */
  bank: () => ReadonlyMap<string, PreparedRecipe>;
}

/** Planner views of valid rows, each with its stored name. Invalid content is skipped. */
function sourcesOf(
  rows: readonly { id: string; content: unknown; bankId?: string | null }[],
  bank: readonly { id: string; content: unknown }[],
  foods: FoodReference['foods'],
): DeckSource[] {
  // Any stored content may be read here, a JSON `null` included: `recipePool` validates every
  // content and only valid ones (with a string name) come back.
  const nameOf = (content: unknown) => (content as Partial<RecipeContent> | null)?.name ?? '';
  const names = new Map<string, string>();
  for (const r of rows) names.set(r.id, nameOf(r.content));
  for (const b of bank) names.set(bankRef(b.id), nameOf(b.content));
  return recipePool({ household: rows, bank }, foods).recipes.map((recipe) => ({
    recipe,
    name: names.get(recipe.id) ?? '',
  }));
}

export function tasteRoutes({ requireScope, reference, bank }: TasteDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });
  app.use('*', requireScope);

  app.get('/deck', async (c) => {
    const { sdb } = c.var;
    let prefs;
    try {
      prefs = await ownFoodPrefs(sdb);
    } catch (e) {
      if (!(e instanceof StoredPrefsInvalid)) throw e;
      console.error(['prefs_doc_invalid', ...e.codes].join(':'));
      return c.json({ error: 'internal' }, 500);
    }
    const { foods } = reference();
    const all = await sdb.shared.select('recipe', {});
    const live = all.filter((r) => r.archivedAt === null);
    // A bank ref and the household copy with that `bank_id` are one dish (027d).
    const alias = Object.fromEntries(
      live.flatMap((r) => (r.bankId === null ? [] : [[bankRef(r.bankId), r.id] as const])),
    );
    const ideas = bankCandidates(
      [...bank()].map(([id, p]) => ({ id, content: p.content })),
      all.map((r) => ({
        bankId: r.bankId,
        nameKey: r.nameKey,
        archived: r.archivedAt !== null,
      })),
    );
    // Hard hits on the caller's own eater only (no plan needed for them).
    const eater = eaterFromPrefs(sdb.scope.personId, null, prefs, alias);
    const deck = deckCards({
      house: sourcesOf(
        live.map((r) => ({ id: r.id, content: r.content })),
        [],
        foods,
      ),
      ideas: sourcesOf([], ideas, foods),
      taste: prefs.taste,
      alias,
      eater,
    });
    return c.json(deck);
  });

  return app;
}
