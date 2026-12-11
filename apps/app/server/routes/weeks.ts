/**
 * `/api/weeks/:start` (spec 033b, ADR-067): read, generate and approve the household's stored week
 * proposal for this or next Lisbon week. The scope comes only from the session (no household or
 * person id in any request); every response is the caller's own projection. Errors are `{ code }`
 * only; a stored doc that fails to load is a 500 logged as codes, never overwritten except by an
 * explicit regenerate (`rev: null` when the caller cannot read the stored week).
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { StoredContextInvalid } from '../context/store.ts';
import type { ScopeEnv } from '../http/scope.ts';
import {
  approve,
  generate,
  readWeek,
  StoredWeekInvalid,
  type WeekDeps,
  type WeekError,
  WeekGenerateInvalid,
  type WeekOutcome,
} from '../weeks/service.ts';

export const WEEK_BODY_LIMIT = 16 * 1024;

export interface WeekRouteDeps extends WeekDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
}

type C = Context<ScopeEnv>;

const STATUS: Record<WeekError, 400 | 404 | 409> = {
  WEEK_OUT_OF_RANGE: 400,
  WEEK_NOT_FOUND: 404,
  WEEK_STALE: 409,
  NO_RECIPES: 409,
};

const limit = bodyLimit({
  maxSize: WEEK_BODY_LIMIT,
  onError: (c) => {
    c.header('cache-control', 'no-store');
    return c.json({ code: 'PAYLOAD_TOO_LARGE' }, 413);
  },
});

/** A JSON object body with exactly `keys`, or null. */
async function readBody(c: C, keys: readonly string[]): Promise<Record<string, unknown> | null> {
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text()) as unknown;
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const got = Object.keys(body);
  return got.length === keys.length && keys.every((k) => got.includes(k))
    ? (body as Record<string, unknown>)
    : null;
}

const isRev = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Stored docs that fail to load and generated weeks that fail the gate: 500, codes only. */
async function guarded(c: C, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof StoredWeekInvalid) console.error(['week_doc_invalid', ...e.codes].join(':'));
    else if (e instanceof StoredContextInvalid)
      console.error(['context_doc_invalid', ...e.codes].join(':'));
    else if (e instanceof WeekGenerateInvalid) console.error('week_generate_invalid');
    else throw e;
    return c.json({ error: 'internal' }, 500);
  }
}

function answer(c: C, r: WeekOutcome, ok: 200 | 201 = 200): Response {
  if (!r.ok) return c.json({ code: r.code }, STATUS[r.code]);
  return c.json({ week: r.week }, ok);
}

export function weekRoutes({ requireScope, ...deps }: WeekRouteDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });
  app.use('*', requireScope);

  app.get('/:start', (c) =>
    guarded(c, async () => answer(c, await readWeek(c.var.sdb, c.req.param('start'), deps))),
  );

  app.post('/:start/generate', limit, (c) =>
    guarded(c, async () => {
      const body = await readBody(c, ['rev']);
      if (!body || !(body.rev === null || isRev(body.rev)))
        return c.json({ code: 'INVALID_BODY' }, 400);
      return answer(c, await generate(c.var.sdb, c.req.param('start'), body.rev, deps), 201);
    }),
  );

  app.post('/:start/approve', limit, (c) =>
    guarded(c, async () => {
      const body = await readBody(c, ['rev', 'approved']);
      if (!body || !isRev(body.rev) || typeof body.approved !== 'boolean')
        return c.json({ code: 'INVALID_BODY' }, 400);
      return answer(
        c,
        await approve(c.var.sdb, c.req.param('start'), body.rev, body.approved, deps),
      );
    }),
  );

  return app;
}
