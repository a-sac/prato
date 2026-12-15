/**
 * `/api/prices` (spec 060c): record a manual price and delete a mistaken one. Writes go through
 * `recordPrices`, the one write path. Household logistics only; no person id is stored or returned.
 * Another household's ids look like unknown ones.
 */
import { type IsoDate, isIsoDate } from '@prato/domain';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { jsonBodyLimit, readJsonObject as readBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { type PriceInput, recordPrices } from '../prices/record.ts';
import type { ConfidenceLevel } from '@prato/domain';

export const MAX_BODY_BYTES = 4 * 1024;

export interface PricesDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  today: () => IsoDate;
}

export const RECEIPT_MAX_BODY_BYTES = 32 * 1024;

const limit = jsonBodyLimit(MAX_BODY_BYTES);
const receiptLimit = jsonBodyLimit(RECEIPT_MAX_BODY_BYTES);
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
  if (b.label !== undefined && b.label !== null && typeof b.label !== 'string') bad('label');
  if (typeof b.priceCents !== 'number') bad('priceCents');
  if (b.observedOn !== undefined && !isIsoDate(b.observedOn)) bad('observedOn');
  if (b.promoUntil !== undefined && b.promoUntil !== null && !isIsoDate(b.promoUntil))
    bad('promoUntil');
  if (!optNum('promoMinPacks')) bad('promoMinPacks');
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    input: {
      storeId: b.storeId as string,
      key: b.key as string,
      ...(typeof b.packSize === 'number' ? { packSize: b.packSize } : {}),
      ...(b.loose === true ? { loose: true } : {}),
      label: typeof b.label === 'string' ? b.label : null,
      priceCents: b.priceCents as number,
      ...(b.observedOn === undefined ? {} : { observedOn: b.observedOn as string }),
      ...(typeof b.promoUntil === 'string' ? { promoUntil: b.promoUntil } : {}),
      ...(typeof b.promoMinPacks === 'number' ? { promoMinPacks: b.promoMinPacks } : {}),
      ...(b.confirm === true ? { confirm: true } : {}),
    },
  };
}

const RECEIPT_POINT_KEYS = new Set([
  'key',
  'packSize',
  'loose',
  'label',
  'priceCents',
  'confidence',
  'confirm',
]);
const CONFIDENCES = new Set(['low', 'medium', 'high']);

type ReceiptParsed =
  | { ok: true; storeId: string; observedOn: string; points: PriceInput[] }
  | { ok: false; issues: { code: string; path: string }[] };

function parseReceipt(b: Record<string, unknown> | null): ReceiptParsed {
  const issues: { code: string; path: string }[] = [];
  const bad = (path: string) => issues.push({ code: 'badShape', path });
  if (!b) return { ok: false, issues: [{ code: 'badShape', path: '' }] };
  for (const k of Object.keys(b))
    if (k !== 'storeId' && k !== 'observedOn' && k !== 'points') bad(k);
  if (typeof b.storeId !== 'string' || !UUID.test(b.storeId)) bad('storeId');
  if (!isIsoDate(b.observedOn)) bad('observedOn');
  const raw = b.points;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100) {
    issues.push({ code: 'badCount', path: 'points' });
  }
  if (issues.length > 0 || !Array.isArray(raw)) return { ok: false, issues };
  const points: PriceInput[] = [];
  for (const [i, rp] of raw.entries()) {
    const at = (k: string) => (k === '' ? `points.${String(i)}` : `points.${String(i)}.${k}`);
    if (typeof rp !== 'object' || rp === null || Array.isArray(rp)) {
      bad(at(''));
      continue;
    }
    const { confidence, ...rest } = rp as Record<string, unknown>;
    // Receipt points carry no promo fields and never choose their own store or date.
    for (const k of Object.keys(rest)) if (!RECEIPT_POINT_KEYS.has(k)) bad(at(k));
    if (
      confidence !== undefined &&
      (typeof confidence !== 'string' || !CONFIDENCES.has(confidence))
    )
      bad(at('confidence'));
    const one = parseBody({ ...rest, storeId: b.storeId, observedOn: b.observedOn });
    if (!one.ok) {
      for (const x of one.issues)
        if (RECEIPT_POINT_KEYS.has(x.path)) issues.push({ code: x.code, path: at(x.path) });
      continue;
    }
    points.push({
      ...one.input,
      ...(typeof confidence === 'string' ? { confidence: confidence as ConfidenceLevel } : {}),
    });
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, storeId: b.storeId as string, observedOn: b.observedOn as string, points };
}

function parseUndo(
  b: Record<string, unknown> | null,
): { pointIds: string[]; filledLabels: { storeProductId: string; label: string }[] } | null {
  if (!b || Object.keys(b).some((k) => k !== 'pointIds' && k !== 'filledLabels')) return null;
  const ids = b.pointIds;
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 100 ||
    !ids.every((x) => typeof x === 'string' && UUID.test(x))
  ) {
    return null;
  }
  const raw = b.filledLabels ?? [];
  if (!Array.isArray(raw) || raw.length > 100) return null;
  const filledLabels: { storeProductId: string; label: string }[] = [];
  for (const f of raw) {
    if (typeof f !== 'object' || f === null || Array.isArray(f)) return null;
    const o = f as Record<string, unknown>;
    if (
      Object.keys(o).some((k) => k !== 'storeProductId' && k !== 'label') ||
      typeof o.storeProductId !== 'string' ||
      !UUID.test(o.storeProductId) ||
      typeof o.label !== 'string' ||
      o.label.length === 0 ||
      o.label.length > 400
    ) {
      return null;
    }
    filledLabels.push({ storeProductId: o.storeProductId, label: o.label });
  }
  return { pointIds: ids as string[], filledLabels };
}

type RecordFailure = Exclude<Awaited<ReturnType<typeof recordPrices>>, { ok: true }>;

/** The one mapping from a failed `recordPrices` to its HTTP answer; `index` rides along when known. */
function recordError(c: Context, r: RecordFailure) {
  switch (r.code) {
    case 'INVALID_BODY':
      return c.json(
        {
          code: r.code,
          issues: r.issues.map(({ code, path, index }) => ({ code, path, index })),
        },
        400,
      );
    case 'PRICE_JUMP':
      return c.json({ code: r.code, index: r.index, previous: r.previous }, 409);
    case 'STORE_PRODUCT_LIMIT':
      return c.json({ code: r.code }, 409);
    default:
      return c.json({ code: r.code }, 404);
  }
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
    return recordError(c, r);
  });

  app.post('/receipt', receiptLimit, async (c) => {
    const parsed = parseReceipt(await readBody(c.req.raw));
    if (!parsed.ok) return c.json({ code: 'INVALID_BODY', issues: parsed.issues }, 400);
    const r = await recordPrices(c.var.sdb, {
      source: 'receipt',
      today: today(),
      points: parsed.points,
    });
    if (r.ok) {
      return c.json(
        {
          pointIds: r.results.map((x) => x.pointId),
          // What the receipt wrote into empty labels; undo clears exactly these (compare-and-clear).
          filledLabels: r.results.flatMap((x) =>
            x.filledLabel === null
              ? []
              : [{ storeProductId: x.storeProductId, label: x.filledLabel }],
          ),
          results: r.results.map((x) => ({ storeProductId: x.storeProductId, summary: x.summary })),
        },
        201,
      );
    }
    return recordError(c, r);
  });

  app.post('/receipt/undo', receiptLimit, async (c) => {
    const b = await readBody(c.req.raw);
    const parsed = parseUndo(b);
    if (!parsed) {
      return c.json({ code: 'INVALID_BODY', issues: [{ code: 'badShape', path: 'body' }] }, 400);
    }
    const { pointIds, filledLabels } = parsed;
    // Two statements in one transaction, both scoped to the household. A label is cleared only while
    // it still equals what the receipt wrote, so a name edited since (or a manual one) is kept.
    await c.var.sdb.transaction(async (tx) => {
      await tx.shared.delete('price_point', (t, o) =>
        o.and(o.inArray(t.id, pointIds), o.eq(t.source, 'receipt')),
      );
      if (filledLabels.length > 0) {
        await tx.shared.update('store_product', { label: null }, (t, o) =>
          o.or(
            ...filledLabels.map((f) => o.and(o.eq(t.id, f.storeProductId), o.eq(t.label, f.label))),
          ),
        );
      }
    });
    return c.body(null, 204);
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
