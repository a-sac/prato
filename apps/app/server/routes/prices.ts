/**
 * `/api/prices` (spec 060c): record a manual price and delete a mistaken one. Writes go through
 * `recordPrices`, the one write path. Household logistics only; no person id is stored or returned.
 * Another household's ids look like unknown ones.
 */
import { type IsoDate, isIsoDate } from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import { jsonBodyLimit, readJsonObject as readBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { type PriceInput, recordPrices } from '../prices/record.ts';

export const MAX_BODY_BYTES = 4 * 1024;

export interface PricesDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  today: () => IsoDate;
}

const limit = jsonBodyLimit(MAX_BODY_BYTES);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED = new Set([
  'storeId',
  'key',
  'packSize',
  'loose',
  'label',
  'priceCents',
  'observedOn',
  'promoUntil',
  'promoMinPacks',
  'confirm',
]);
const LABEL_MAX = 80;

type Parsed =
  { ok: true; input: PriceInput } | { ok: false; issues: { code: string; path: string }[] };

function parseBody(b: Record<string, unknown> | null): Parsed {
  const issues: { code: string; path: string }[] = [];
  const bad = (path: string) => issues.push({ code: 'badShape', path });
  if (!b) return { ok: false, issues: [{ code: 'badShape', path: '' }] };
  for (const k of Object.keys(b)) if (!ALLOWED.has(k)) bad(k);
  const optNum = (k: string) => b[k] === undefined || b[k] === null || typeof b[k] === 'number';
  if (typeof b.storeId !== 'string' || !UUID.test(b.storeId)) bad('storeId');
  if (typeof b.key !== 'string' || b.key.length === 0 || b.key.length > 200) bad('key');
  if (!optNum('packSize')) bad('packSize');
  if (b.loose !== undefined && typeof b.loose !== 'boolean') bad('loose');
  if (b.confirm !== undefined && typeof b.confirm !== 'boolean') bad('confirm');
  if (
    b.label !== undefined &&
    b.label !== null &&
    (typeof b.label !== 'string' || Array.from(b.label).length > LABEL_MAX)
  )
    bad('label');
  if (typeof b.priceCents !== 'number') bad('priceCents');
  if (b.observedOn !== undefined && !isIsoDate(b.observedOn)) bad('observedOn');
  if (b.promoUntil !== undefined && b.promoUntil !== null && !isIsoDate(b.promoUntil))
    bad('promoUntil');
  if (!optNum('promoMinPacks')) bad('promoMinPacks');
  if (issues.length > 0) return { ok: false, issues };
  const label = typeof b.label === 'string' ? b.label.normalize('NFC').trim() : '';
  return {
    ok: true,
    input: {
      storeId: b.storeId as string,
      key: b.key as string,
      ...(typeof b.packSize === 'number' ? { packSize: b.packSize } : {}),
      ...(b.loose === true ? { loose: true } : {}),
      label: label === '' ? null : label,
      priceCents: b.priceCents as number,
      ...(b.observedOn === undefined ? {} : { observedOn: b.observedOn as string }),
      ...(typeof b.promoUntil === 'string' ? { promoUntil: b.promoUntil } : {}),
      ...(typeof b.promoMinPacks === 'number' ? { promoMinPacks: b.promoMinPacks } : {}),
      ...(b.confirm === true ? { confirm: true } : {}),
    },
  };
}

export function priceRoutes({ requireScope, today }: PricesDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });

  app.post('/', limit, async (c) => {
    const parsed = parseBody(await readBody(c.req.raw));
    if (!parsed.ok) return c.json({ code: 'INVALID_BODY', issues: parsed.issues }, 400);
    const r = await recordPrices(c.var.sdb, {
      source: 'manual',
      today: today(),
      points: [parsed.input],
    });
    if (r.ok) {
      const first = r.results[0];
      if (!first) throw new Error('no_result');
      return c.json({ storeProductId: first.storeProductId, summary: first.summary }, 201);
    }
    switch (r.code) {
      case 'INVALID_BODY':
        return c.json(
          { code: r.code, issues: r.issues.map(({ code, path }) => ({ code, path })) },
          400,
        );
      case 'PRICE_JUMP':
        return c.json({ code: r.code, previous: r.previous }, 409);
      case 'STORE_PRODUCT_LIMIT':
        return c.json({ code: r.code }, 409);
      default:
        return c.json({ code: r.code }, 404);
    }
  });

  app.delete('/:id', async (c) => {
    const id = c.req.param('id');
    if (UUID.test(id)) {
      await c.var.sdb.shared.delete('price_point', (t, o) => o.eq(t.id, id));
    }
    return c.body(null, 204);
  });

  return app;
}
