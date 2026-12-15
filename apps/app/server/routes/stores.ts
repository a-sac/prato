/**
 * `/api/stores` (spec 060b): the household's own shops, named by the household (no seeded names).
 * Household logistics only, reached through `c.var.sdb.shared`; no person id, member name or plan
 * data is stored or returned. Archiving keeps the store's products and prices, so adding the same
 * name again restores them. Another household's ids look like unknown ones (404).
 */
import {
  addDays,
  type IngredientUnit,
  type IsoDate,
  isPlainText,
  normaliseName,
  type PricePoint,
  PRICE_BOUNDS,
} from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import { retryOnUnique } from '../db/errors.ts';
import { jsonBodyLimit, readJsonObject as readBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { summarise, toPricePoint } from '../prices/record.ts';
import { indexOf, loadRows } from '../products/usage.ts';

export const MAX_BODY_BYTES = 2 * 1024;
export const STORE_NAME_MAX = 40;

export interface StoresDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The household's "today" (server clock at the route boundary). */
  today: () => IsoDate;
}

const limit = jsonBodyLimit(MAX_BODY_BYTES);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const publicStore = (s: { id: string; name: string }) => ({ id: s.id, name: s.name });

type NameResult =
  { ok: true; name: string; key: string } | { ok: false; issues: { code: string; path: string }[] };

/** The only body shape of POST and PATCH: `{ name }`. */
function readName(body: Record<string, unknown> | null): NameResult {
  const bad = (code: string) => ({ ok: false as const, issues: [{ code, path: 'name' }] });
  if (!body || Object.keys(body).some((k) => k !== 'name') || typeof body.name !== 'string') {
    return bad('badShape');
  }
  const name = body.name.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (name === '') return bad('blank');
  if (Array.from(name).length > STORE_NAME_MAX) return bad('tooLong');
  if (!isPlainText(name)) return bad('badText');
  const key = normaliseName(name);
  if (key === '') return bad('blank');
  return { ok: true, name, key };
}

export function storeRoutes({ requireScope, today }: StoresDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });

  const storeNotFound = (c: { json: (b: unknown, s: 404) => Response }) =>
    c.json({ code: 'STORE_NOT_FOUND' }, 404);

  app.get('/', async (c) => {
    const rows = await c.var.sdb.shared.select('store', {
      where: (t, o) => o.isNull(t.archivedAt),
    });
    const collator = new Intl.Collator('pt-PT');
    const stores = rows
      .map(publicStore)
      .sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
    return c.json({ stores });
  });

  app.get('/:id/prices', async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return storeNotFound(c);
    const sdb = c.var.sdb;
    const [store] = await sdb.shared.select('store', {
      where: (t, o) => o.and(o.eq(t.id, id), o.isNull(t.archivedAt)),
    });
    if (!store) return storeNotFound(c);
    const sps = await sdb.shared.select('store_product', {
      where: (t, o) => o.and(o.eq(t.storeId, id), o.isNull(t.archivedAt)),
    });
    const ids = sps.map((s) => s.id);
    const now = today();
    // Older points never count (effectivePrice ignores them), so the read is bounded.
    const since = addDays(now, -PRICE_BOUNDS.maxAgeDays);
    const pts =
      ids.length === 0
        ? []
        : await sdb.shared.select('price_point', {
            where: (t, o) => o.and(o.inArray(t.storeProductId, ids), o.gte(t.observedOn, since)),
          });
    const byProduct = new Map<string, PricePoint[]>();
    for (const p of pts) {
      const list = byProduct.get(p.storeProductId);
      if (list) list.push(toPricePoint(p));
      else byProduct.set(p.storeProductId, [toPricePoint(p)]);
    }
    const index = indexOf(await loadRows(sdb));
    const collator = new Intl.Collator('pt-PT');
    const products = sps
      .map((sp) => ({
        storeProductId: sp.id,
        key: sp.itemKey,
        name: index.products.get(sp.itemKey)?.name ?? sp.itemKey,
        label: sp.label,
        unit: sp.unit as IngredientUnit,
        packSize: sp.packSize,
        loose: sp.loose,
        price: summarise(sp, byProduct.get(sp.id) ?? [], now),
      }))
      .sort(
        (a, b) =>
          collator.compare(a.name, b.name) ||
          a.packSize - b.packSize ||
          (a.storeProductId < b.storeProductId ? -1 : 1),
      );
    return c.json({ store: publicStore(store), products });
  });

  app.post('/', limit, async (c) => {
    const parsed = readName(await readBody(c.req.raw));
    if (!parsed.ok) return c.json({ code: 'INVALID_BODY', issues: parsed.issues }, 400);
    const { name, key } = parsed;
    // One retry: a parallel insert of the same name wins the unique key, then this call is a read.
    const out = await retryOnUnique(() =>
      c.var.sdb.transaction(async (tx) => {
        const rows = await tx.shared.select('store', {});
        const same = rows.find((r) => r.nameKey === key);
        if (same?.archivedAt === null) {
          return { status: 200 as const, body: { store: publicStore(same), created: false } };
        }
        const live = rows.filter((r) => r.archivedAt === null).length;
        if (live >= PRICE_BOUNDS.storesMax) {
          return { status: 409 as const, body: { code: 'STORE_LIMIT' } };
        }
        if (same) {
          const [row] = await tx.shared.update('store', { archivedAt: null }, (t, o) =>
            o.eq(t.id, same.id),
          );
          if (!row) throw new Error('restore_failed');
          return { status: 200 as const, body: { store: publicStore(row), created: false } };
        }
        const [row] = await tx.shared.insert('store', { name, nameKey: key });
        if (!row) throw new Error('insert_failed');
        return { status: 201 as const, body: { store: publicStore(row), created: true } };
      }),
    );
    return c.json(out.body, out.status);
  });

  app.patch('/:id', limit, async (c) => {
    const id = c.req.param('id');
    const parsed = readName(await readBody(c.req.raw));
    if (!parsed.ok) return c.json({ code: 'INVALID_BODY', issues: parsed.issues }, 400);
    if (!UUID.test(id)) return storeNotFound(c);
    const { name, key } = parsed;
    const out = await retryOnUnique(() =>
      c.var.sdb.transaction(async (tx) => {
        const rows = await tx.shared.select('store', {});
        const mine = rows.find((r) => r.id === id && r.archivedAt === null);
        if (!mine) return { status: 404 as const, body: { code: 'STORE_NOT_FOUND' } };
        const clash = rows.find((r) => r.id !== id && r.nameKey === key);
        if (clash) {
          // An archived store keeps its name key; say so, so the client can offer a restore (POST).
          const code = clash.archivedAt === null ? 'STORE_NAME_TAKEN' : 'STORE_NAME_ARCHIVED';
          return { status: 409 as const, body: { code } };
        }
        const [row] = await tx.shared.update('store', { name, nameKey: key }, (t, o) =>
          o.eq(t.id, id),
        );
        if (!row) throw new Error('update_failed');
        return { status: 200 as const, body: { store: publicStore(row) } };
      }),
    );
    return c.json(out.body, out.status);
  });

  app.delete('/:id', async (c) => {
    const id = c.req.param('id');
    if (!UUID.test(id)) return storeNotFound(c);
    const rows = await c.var.sdb.shared.update('store', { archivedAt: new Date() }, (t, o) =>
      o.and(o.eq(t.id, id), o.isNull(t.archivedAt)),
    );
    if (rows.length === 0) return storeNotFound(c);
    return c.body(null, 204);
  });

  app.delete('/:id/products/:spId', async (c) => {
    const id = c.req.param('id');
    const spId = c.req.param('spId');
    if (!UUID.test(id) || !UUID.test(spId)) return c.json({ code: 'PRODUCT_NOT_FOUND' }, 404);
    const rows = await c.var.sdb.shared.update(
      'store_product',
      { archivedAt: new Date() },
      (t, o) => o.and(o.eq(t.id, spId), o.eq(t.storeId, id), o.isNull(t.archivedAt)),
    );
    if (rows.length === 0) return c.json({ code: 'PRODUCT_NOT_FOUND' }, 404);
    return c.body(null, 204);
  });

  return app;
}
