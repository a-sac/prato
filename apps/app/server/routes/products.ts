/**
 * `/api/products` (spec 041c): the household's product catalog on top of the committed food and
 * reference lists. One `household_product` row per custom product and per key with usage or a
 * recurring schedule, reached only through `c.var.sdb.shared`. The server resolves names with the
 * domain (`resolveProduct`) against its own index and validates every write. Another household's
 * rows are never visible. Responses carry product facts and counts only.
 */
import {
  AISLES,
  type Aisle,
  type IsoDate,
  PRODUCT_BOUNDS,
  type Product,
  RECURRING_EVERY,
  resolveProduct,
  validRecurringQty,
  weekStart,
} from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isUniqueViolation } from '../db/errors.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { indexOf, loadRows, type ProductRow, toHousehold } from '../products/usage.ts';

export const MAX_BODY_BYTES = 4 * 1024;

export interface ProductsDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The household's "today" (server clock at the route boundary). */
  today: () => IsoDate;
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = JSON.parse(await req.text());
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      return v as Record<string, unknown>;
    }
  } catch {
    // falls through
  }
  return null;
}

const limit = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: (c) => {
    c.header('cache-control', 'no-store');
    return c.json({ code: 'PAYLOAD_TOO_LARGE' }, 413);
  },
});

const isAisle = (a: unknown): a is Aisle => (AISLES as readonly unknown[]).includes(a);

function publicProduct(p: Product) {
  return {
    key: p.key,
    name: p.name,
    aliases: p.aliases,
    aisle: p.aisle,
    unit: p.unit,
    ...(p.packs === undefined ? {} : { packs: p.packs }),
    source: p.source,
  };
}

function publicRow(r: ProductRow) {
  const h = toHousehold(r);
  return { key: h.key, custom: h.custom, usage: h.usage, recurring: h.recurring };
}

const liveCustom = (rows: readonly ProductRow[]): number =>
  rows.filter((r) => r.name !== null && r.archivedAt === null).length;

export function productRoutes({ requireScope, today }: ProductsDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });

  const notFound = (c: { json: (b: unknown, s: 404) => Response }) =>
    c.json({ code: 'PRODUCT_NOT_FOUND' }, 404);

  app.get('/', async (c) => {
    const rows = await loadRows(c.var.sdb);
    const live = rows
      .filter((r) => r.archivedAt === null)
      .sort((a, b) => cmp(a.itemKey, b.itemKey));
    return c.json({ products: live.map(publicRow) });
  });

  app.post('/', limit, async (c) => {
    const body = await readBody(c.req.raw);
    if (!body || Object.keys(body).some((k) => k !== 'name') || typeof body.name !== 'string') {
      return c.json({ code: 'INVALID_BODY' }, 400);
    }
    const text = body.name;
    // One retry: a parallel insert of the same key wins the unique index, then this call is a read.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const out = await c.var.sdb.transaction(async (tx) => {
          const rows = await loadRows(tx);
          const index = indexOf(rows);
          const r = resolveProduct(index, text);
          if ('invalid' in r)
            return {
              status: 400 as const,
              body: { code: 'INVALID_BODY', issues: [{ code: r.invalid, path: 'name' }] },
            };
          if ('existing' in r) {
            return {
              status: 200 as const,
              body: { product: publicProduct(r.existing), created: false },
            };
          }
          const { key, name, aisle } = r.new;
          const archived = rows.find((x) => x.itemKey === key);
          if (liveCustom(rows) >= PRODUCT_BOUNDS.customMax) {
            return { status: 409 as const, body: { code: 'PRODUCT_LIMIT' } };
          }
          let row: ProductRow | undefined;
          if (archived) {
            [row] = await tx.shared.update(
              'household_product',
              { archivedAt: null, ...(archived.name === null ? { name, aisle } : {}) },
              (t, o) => o.eq(t.id, archived.id),
            );
          } else {
            [row] = await tx.shared.insert('household_product', { itemKey: key, name, aisle });
          }
          if (!row?.name || !row.aisle) throw new Error('insert_failed');
          const product: Product = {
            key,
            name: row.name,
            aliases: [],
            aisle: row.aisle as Aisle,
            unit: 'unit',
            source: 'custom',
          };
          return { status: 201 as const, body: { product: publicProduct(product), created: true } };
        });
        return c.json(out.body, out.status);
      } catch (err) {
        if (attempt === 0 && isUniqueViolation(err)) continue;
        throw err;
      }
    }
    return c.json({ code: 'INTERNAL' }, 500);
  });

  app.patch('/:key', limit, async (c) => {
    const key = c.req.param('key');
    const body = await readBody(c.req.raw);
    if (
      !body ||
      Object.keys(body).length === 0 ||
      Object.keys(body).some((k) => k !== 'aisle' && k !== 'recurring')
    ) {
      return c.json({ code: 'INVALID_BODY' }, 400);
    }
    const issues: { code: string; path: string }[] = [];
    if ('aisle' in body && !isAisle(body.aisle)) issues.push({ code: 'badAisle', path: 'aisle' });
    const rec = body.recurring;
    const hasRec = 'recurring' in body;
    if (hasRec && rec !== null) {
      const probe: unknown = rec;
      if (typeof probe !== 'object' || probe === null || Array.isArray(probe)) {
        issues.push({ code: 'badShape', path: 'recurring' });
      } else {
        const r = probe as Record<string, unknown>;
        if (Object.keys(r).some((k) => k !== 'everyWeeks' && k !== 'qty')) {
          issues.push({ code: 'badShape', path: 'recurring' });
        }
        if (!(RECURRING_EVERY as readonly unknown[]).includes(r.everyWeeks)) {
          issues.push({ code: 'badEveryWeeks', path: 'recurring.everyWeeks' });
        }
        if (typeof r.qty !== 'number') issues.push({ code: 'badQty', path: 'recurring.qty' });
      }
    }
    if (issues.length > 0) return c.json({ code: 'INVALID_BODY', issues }, 400);

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const out = await c.var.sdb.transaction(async (tx) => {
          const rows = await loadRows(tx);
          const index = indexOf(rows);
          const product = index.products.get(key);
          if (!product) return { status: 404 as const, body: { code: 'PRODUCT_NOT_FOUND' } };
          if ('aisle' in body && product.source !== 'custom') {
            return { status: 400 as const, body: { code: 'PRODUCT_NOT_CUSTOM' } };
          }
          const row = rows.find((x) => x.itemKey === key && x.archivedAt === null);
          const set: Partial<
            Pick<ProductRow, 'aisle' | 'everyWeeks' | 'recurringQty' | 'recurringFrom'>
          > = {};
          if ('aisle' in body) set.aisle = body.aisle as string;
          if (hasRec) {
            if (rec === null) {
              set.everyWeeks = null;
              set.recurringQty = null;
              set.recurringFrom = null;
            } else {
              const { everyWeeks, qty } = rec as { everyWeeks: 1 | 2 | 4; qty: number };
              if (!validRecurringQty(qty, product.unit)) {
                return {
                  status: 400 as const,
                  body: {
                    code: 'INVALID_BODY',
                    issues: [{ code: 'badQty', path: 'recurring.qty' }],
                  },
                };
              }
              set.everyWeeks = everyWeeks;
              set.recurringQty = qty;
              set.recurringFrom =
                row?.everyWeeks === everyWeeks && row.recurringFrom !== null
                  ? row.recurringFrom
                  : weekStart(today());
            }
          }
          let saved: ProductRow | undefined;
          if (row) {
            [saved] = await tx.shared.update('household_product', set, (t, o) =>
              o.eq(t.id, row.id),
            );
          } else {
            [saved] = await tx.shared.insert('household_product', { itemKey: key, ...set });
          }
          if (!saved) throw new Error('write_failed');
          return { status: 200 as const, body: publicRow(saved) };
        });
        return c.json(out.body, out.status);
      } catch (err) {
        if (attempt === 0 && isUniqueViolation(err)) continue;
        throw err;
      }
    }
    return c.json({ code: 'INTERNAL' }, 500);
  });

  app.delete('/:key', async (c) => {
    const key = c.req.param('key');
    const rows = await c.var.sdb.shared.update(
      'household_product',
      { archivedAt: new Date(), everyWeeks: null, recurringQty: null, recurringFrom: null },
      (t, o) => o.and(o.eq(t.itemKey, key), o.isNotNull(t.name), o.isNull(t.archivedAt)),
    );
    if (rows.length === 0) return notFound(c);
    return c.body(null, 204);
  });

  return app;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
