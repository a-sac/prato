/**
 * `/api/shopping` (spec 042b, ADR-091): the household's shared list for this and next Lisbon week.
 * `GET` reads it (ETag, `If-None-Match` answers 304); `POST /ops` applies check-off, "at home",
 * remove and add ops as last-write-wins registers; `POST /:start/generate` (042c) builds the week's
 * lines from the stored week and the recurring items and merges them into the list. The scope comes only from the session (no
 * household or person id in any request); the household's rows are the only ones visible.
 * Errors are `{ code }` only.
 */
import {
  addDays,
  isIsoDate,
  type IsoDate,
  type ListOp,
  LIST_BOUNDS,
  weekStart,
} from '@prato/domain';
import { createHash, randomUUID } from 'node:crypto';
import { Hono, type MiddlewareHandler } from 'hono';
import type { RateLimitResult } from '../db/mcp-principal.ts';
import { jsonBodyLimit, readJsonObject } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { indexOf, loadRows, recordBought } from '../products/usage.ts';
import { StoredWeekInvalid } from '../db/weeks.ts';
import { appEstimateSource, readEstimate } from '../shopping/estimate.ts';
import { generateList } from '../shopping/generate.ts';
import type { Bank } from '../shopping/recipes.ts';
import { readShopping, type ShoppingBody } from '../shopping/view.ts';

export const SHOPPING_BODY_LIMIT = 32 * 1024;

export interface ShoppingRouteDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The household's "today" (Europe/Lisbon). */
  today: () => IsoDate;
  /** Wall clock in epoch ms. */
  now: () => number;
  /** The per-person limit of `POST /ops` and `POST /:start/generate` (one shared bucket); `null` when no database is configured. */
  limit: ((personId: string, nowMs: number) => Promise<RateLimitResult>) | null;
  /** Ids of new generated lines; defaults to random UUIDs. */
  newId?: () => string;
  /** The prepared recipe bank (027e) that resolves bank refs on proposed shared cells; empty by default. */
  bank?: Bank;
}

const NO_BANK: Bank = () => new Map();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^(food|name):.{1,200}$/s;

const limitBody = jsonBodyLimit(SHOPPING_BODY_LIMIT);

const hasExactly = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const got = Object.keys(o);
  return got.length === keys.length && keys.every((k) => got.includes(k));
};

function parseOp(raw: unknown): ListOp | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || !UUID.test(o.id)) return null;
  if (typeof o.at !== 'number' || !Number.isFinite(o.at) || o.at < 0) return null;
  if (o.op === 'add') {
    if (!hasExactly(o, ['op', 'id', 'key', 'at'])) return null;
    if (typeof o.key !== 'string' || !KEY.test(o.key)) return null;
    return { op: 'add', id: o.id, key: o.key, at: o.at };
  }
  if (o.op === 'check' || o.op === 'atHome' || o.op === 'remove') {
    if (!hasExactly(o, ['op', 'id', 'value', 'at']) || typeof o.value !== 'boolean') return null;
    return { op: o.op, id: o.id, value: o.value, at: o.at };
  }
  return null;
}

/** `{ ops }` with 1 to `opsMax` well-formed ops, or null. */
function parseOps(body: Record<string, unknown> | null): ListOp[] | null {
  if (!body || !hasExactly(body, ['ops']) || !Array.isArray(body.ops)) return null;
  const raw: unknown[] = body.ops;
  if (raw.length < 1 || raw.length > LIST_BOUNDS.opsMax) return null;
  const ops = raw.map(parseOp);
  return ops.every((o): o is ListOp => o !== null) ? ops : null;
}

const isRev = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export function shoppingRoutes({
  requireScope,
  today,
  now,
  limit,
  newId = randomUUID,
  bank = NO_BANK,
}: ShoppingRouteDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });
  app.use('*', requireScope);

  const etagOf = (body: ShoppingBody): string =>
    `"${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32)}"`;

  app.get('/', async (c) => {
    const body = await readShopping(c.var.sdb, today(), bank);
    const etag = etagOf(body);
    c.header('etag', etag);
    const sent = c.req.header('if-none-match');
    if (sent?.split(',').some((t) => t.trim().replace(/^W\//, '') === etag))
      return c.body(null, 304);
    return c.json(body);
  });

  app.get('/estimate', async (c) => {
    const start = c.req.query('start');
    const now = today();
    const thisWeek = weekStart(now);
    if (!start || !isIsoDate(start) || (start !== thisWeek && start !== addDays(thisWeek, 7)))
      return c.json({ code: 'WEEK_OUT_OF_RANGE' }, 400);
    return c.json(await readEstimate(appEstimateSource(c.var.sdb, now), start, now));
  });

  /** The per-person bucket shared by `/ops` and generate; a 429 response when it is spent. */
  const limited: MiddlewareHandler<ScopeEnv> = async (c, next) => {
    if (limit) {
      const hit = await limit(c.var.sdb.scope.personId, now());
      if (!hit.ok) {
        c.header('retry-after', String(hit.retryAfterS));
        return c.json({ code: 'RATE_LIMITED' }, 429);
      }
    }
    await next();
  };

  app.post('/ops', limitBody, limited, async (c) => {
    const sdb = c.var.sdb;
    const nowMs = now();
    const ops = parseOps(await readJsonObject(c.req.raw));
    if (!ops) return c.json({ code: 'INVALID_BODY' }, 400);

    const index = ops.some((o) => o.op === 'add') ? indexOf(await loadRows(sdb)) : null;
    const result = await sdb.shopping.apply(ops, {
      now: nowMs,
      product: (key) => {
        const p = index?.products.get(key);
        return p ? { name: p.name, aisle: p.aisle, unit: p.unit } : undefined;
      },
    });
    await recordBought(sdb, result.newlyChecked, today());
    return c.json({ ...(await readShopping(sdb, today(), bank)), ignored: result.ignored });
  });

  app.post('/:start/generate', limitBody, limited, async (c) => {
    const sdb = c.var.sdb;
    const body = await readJsonObject(c.req.raw);
    if (!body || !hasExactly(body, ['rev']) || !(body.rev === null || isRev(body.rev)))
      return c.json({ code: 'INVALID_BODY' }, 400);
    try {
      const r = await generateList(sdb, c.req.param('start'), body.rev, {
        today: today(),
        now: now(),
        newId,
        bank,
      });
      if (!r.ok) return c.json({ code: r.code }, r.code === 'LIST_STALE' ? 409 : 400);
    } catch (e) {
      if (!(e instanceof StoredWeekInvalid)) throw e;
      console.error(['week_doc_invalid', ...e.codes].join(':'));
      return c.json({ error: 'internal' }, 500);
    }
    return c.json(await readShopping(sdb, today(), bank));
  });

  return app;
}
