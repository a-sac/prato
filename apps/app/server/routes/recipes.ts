/**
 * `/api/recipes` (spec 026a): the household recipe repertoire. One validated jsonb document per
 * recipe in the household-scoped `recipe` table, reached only through `c.var.sdb.shared`. The
 * server links ingredients to foods and validates (`validateRecipe`) before every write; archive is
 * soft; updates are compare-and-swap on `rev`. Another household's id answers exactly like an
 * unknown one. Errors carry codes and paths only, never recipe text.
 */
import { matchIngredients, recipeContains, type RecipeContent, SENSITIVITIES } from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import { type FoodReference, foodReference } from '../foods/catalog.ts';
import { sqlState } from '../http/errors.ts';
import { jsonBodyLimit, readJsonObject as readBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { recipeBank } from '../recipes/bank.ts';
import { insertRecipe, prepareRecipe, RECIPE_LIMIT } from '../recipes/store.ts';

export const MAX_BODY_BYTES = 64 * 1024;
/** Unarchived recipes per household (the store's `RECIPE_LIMIT`). */
export const MAX_RECIPES = RECIPE_LIMIT;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNIQUE_VIOLATION = '23505';

export interface RecipesDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** Test seam; defaults to the committed catalog and allergen map. */
  reference?: () => FoodReference;
}

const limit = jsonBodyLimit(MAX_BODY_BYTES);

export function recipeRoutes({ requireScope, reference = foodReference }: RecipesDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });

  const notFound = (c: { json: (b: unknown, s: 404) => Response }) =>
    c.json({ code: 'RECIPE_NOT_FOUND' }, 404);

  /** Prepares and validates a document; `ok: false` carries the issues (codes and paths). */
  const prepare = (input: unknown) => prepareRecipe(input, reference());

  const stripKeys = (o: Record<string, unknown>, allowed: readonly string[]): boolean =>
    Object.keys(o).every((k) => allowed.includes(k));

  app.get('/', async (c) => {
    const rows = await c.var.sdb.shared.select('recipe', {
      where: (t, o) => o.isNull(t.archivedAt),
      orderBy: [{ column: 'nameKey' }],
    });
    const items = rows.map((r) => {
      const content = r.content as RecipeContent;
      return {
        id: r.id,
        name: content.name,
        tags: content.tags,
        totalMinutes: content.totalMinutes,
        effort: content.effort,
        hasBimby: content.bimby !== undefined,
        origin: r.origin,
        rev: r.rev,
      };
    });
    return c.json({ items });
  });

  app.get('/:id', async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return notFound(c);
    const [row] = await c.var.sdb.shared.select('recipe', {
      where: (t, o) => o.eq(t.id, id),
      limit: 1,
    });
    if (!row) return notFound(c);
    const content = row.content as RecipeContent;
    const { catalog, foods } = reference();
    return c.json({
      recipe: {
        id: row.id,
        rev: row.rev,
        origin: row.origin,
        archived: row.archivedAt !== null,
        content,
        derived: {
          // Fail closed: unconfirmed allergens read as all of them (same rule as the planner pool).
          contains: recipeContains(content, foods) ?? [...SENSITIVITIES],
          coverage: matchIngredients(content, catalog, foods).coverage,
        },
      },
    });
  });

  app.post('/', limit, async (c) => {
    const body = await readBody(c.req.raw);
    if (!body) return c.json({ code: 'INVALID_BODY' }, 400);
    const hasContent = 'content' in body;
    const hasBank = 'fromBank' in body;
    if (!stripKeys(body, ['content', 'fromBank']) || hasContent === hasBank) {
      return c.json({ code: 'INVALID_BODY' }, 400);
    }
    let input: unknown = body.content;
    let bankId: string | undefined;
    if (hasBank) {
      if (typeof body.fromBank !== 'string') return c.json({ code: 'INVALID_BODY' }, 400);
      const entry = recipeBank(reference()).get(body.fromBank);
      if (!entry) return c.json({ code: 'BANK_RECIPE_NOT_FOUND' }, 404);
      bankId = entry.id;
      input = entry.content;
    }
    const prepared = prepare(input);
    if (!prepared.ok) return c.json({ code: 'INVALID_RECIPE', issues: prepared.issues }, 400);
    const r = await (bankId === undefined
      ? insertRecipe(c.var.sdb, prepared, 'own')
      : insertRecipe(c.var.sdb, prepared, 'bank', bankId));
    if (r.ok) return c.json(r.value, 201);
    if (r.error === 'alreadyAdded') return c.json({ code: 'RECIPE_ALREADY_ADDED', id: r.id }, 409);
    return c.json({ code: r.error === 'limit' ? 'RECIPE_LIMIT' : 'RECIPE_NAME_TAKEN' }, 409);
  });

  app.put('/:id', limit, async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return notFound(c);
    const body = await readBody(c.req.raw);
    if (!body) return c.json({ code: 'INVALID_BODY' }, 400);
    const { rev } = body;
    if (
      !stripKeys(body, ['content', 'rev']) ||
      !('content' in body) ||
      typeof rev !== 'number' ||
      !Number.isSafeInteger(rev) ||
      rev < 1
    ) {
      return c.json({ code: 'INVALID_BODY' }, 400);
    }
    const prepared = prepare(body.content);
    if (!prepared.ok) return c.json({ code: 'INVALID_RECIPE', issues: prepared.issues }, 400);
    try {
      const rows = await c.var.sdb.shared.update(
        'recipe',
        { content: prepared.content, nameKey: prepared.nameKey, rev: rev + 1 },
        (t, o) => o.and(o.eq(t.id, id), o.eq(t.rev, rev), o.isNull(t.archivedAt)),
      );
      if (rows.length === 1) return c.json({ rev: rev + 1 });
    } catch (err) {
      if (sqlState(err) === UNIQUE_VIOLATION) return c.json({ code: 'RECIPE_NAME_TAKEN' }, 409);
      throw err;
    }
    const [row] = await c.var.sdb.shared.select('recipe', {
      where: (t, o) => o.eq(t.id, id),
      limit: 1,
    });
    if (!row) return notFound(c);
    return c.json({ code: row.archivedAt === null ? 'RECIPE_STALE' : 'RECIPE_ARCHIVED' }, 409);
  });

  app.delete('/:id', async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return notFound(c);
    const rows = await c.var.sdb.shared.update('recipe', { archivedAt: new Date() }, (t, o) =>
      o.and(o.eq(t.id, id), o.isNull(t.archivedAt)),
    );
    if (rows.length === 0) {
      const [row] = await c.var.sdb.shared.select('recipe', {
        where: (t, o) => o.eq(t.id, id),
        limit: 1,
      });
      if (!row) return notFound(c);
    }
    return c.body(null, 204);
  });

  app.post('/:id/restore', async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return notFound(c);
    try {
      return await c.var.sdb.transaction(async (sdb) => {
        const [row] = await sdb.shared.select('recipe', {
          where: (t, o) => o.eq(t.id, id),
          limit: 1,
        });
        if (!row) return notFound(c);
        if (row.archivedAt === null) return c.json({ rev: row.rev });
        const live = await sdb.shared.count('recipe', (t, o) => o.isNull(t.archivedAt));
        if (live >= MAX_RECIPES) return c.json({ code: 'RECIPE_LIMIT' }, 409);
        await sdb.shared.update('recipe', { archivedAt: null }, (t, o) => o.eq(t.id, id));
        return c.json({ rev: row.rev });
      });
    } catch (err) {
      if (sqlState(err) === UNIQUE_VIOLATION) return c.json({ code: 'RECIPE_NAME_TAKEN' }, 409);
      throw err;
    }
  });

  return app;
}
