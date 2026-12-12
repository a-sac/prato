/**
 * `/api/recipe-bank` (spec 027b): read-only "Ideias de receitas". The bank is reference content,
 * identical for every household; the only household-scoped field is `addedId` (the caller's
 * unarchived copy, via `sdb.shared`). No person data is read here.
 */
import { matchIngredients, normaliseName, recipeContains, SENSITIVITIES } from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import { type FoodReference, foodReference } from '../foods/catalog.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { recipeBank } from '../recipes/bank.ts';

export interface RecipeBankDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  reference?: () => FoodReference;
}

export function recipeBankRoutes({ requireScope, reference = foodReference }: RecipeBankDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });

  /** The caller household's unarchived copies: bank id -> recipe id. */
  const added = async (sdb: ScopeEnv['Variables']['sdb']): Promise<Map<string, string>> => {
    const rows = await sdb.shared.select('recipe', {
      where: (t, o) => o.and(o.eq(t.origin, 'bank'), o.isNull(t.archivedAt)),
    });
    const m = new Map<string, string>();
    for (const r of rows) if (r.bankId) m.set(r.bankId, r.id);
    return m;
  };

  app.get('/', async (c) => {
    const ref = reference();
    const mine = await added(c.var.sdb);
    const items = [...recipeBank(ref).values()]
      .map(({ id, content }) => ({
        key: normaliseName(content.name),
        item: {
          id,
          name: content.name,
          meals: content.meals,
          tags: content.tags,
          protein: content.protein,
          totalMinutes: content.totalMinutes,
          effort: content.effort,
          hasBimby: content.bimby !== undefined,
          contains: recipeContains(content, ref.foods) ?? [...SENSITIVITIES],
          addedId: mine.get(id) ?? null,
        },
      }))
      .sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
      .map((x) => x.item);
    return c.json({ items });
  });

  app.get('/:id', async (c) => {
    const ref = reference();
    const entry = recipeBank(ref).get(c.req.param('id'));
    if (!entry) return c.json({ code: 'BANK_RECIPE_NOT_FOUND' }, 404);
    const [copy] = await c.var.sdb.shared.select('recipe', {
      where: (t, o) => o.and(o.eq(t.bankId, entry.id), o.isNull(t.archivedAt)),
      limit: 1,
    });
    return c.json({
      recipe: {
        id: entry.id,
        content: entry.content,
        derived: {
          contains: recipeContains(entry.content, ref.foods) ?? [...SENSITIVITIES],
          coverage: matchIngredients(entry.content, ref.catalog, ref.foods).coverage,
        },
        addedId: copy?.id ?? null,
      },
    });
  });

  return app;
}
