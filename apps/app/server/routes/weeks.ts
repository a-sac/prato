/**
 * `/api/weeks/:start` (spec 033b/033d, ADR-067): read, generate, approve and swap meals of the
 * household's stored week proposal for this or next Lisbon week. The scope comes only from the session (no household or
 * person id in any request); every response is the caller's own projection. Errors are `{ code }`
 * only; a stored doc that fails to load is a 500 logged as codes, never overwritten except by an
 * explicit regenerate (`rev: null` when the caller cannot read the stored week).
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { parseGuests } from '@prato/domain';
import { bodyLimit } from 'hono/body-limit';
import { StoredContextInvalid } from '../context/store.ts';
import type { RateLimitResult } from '../db/mcp-principal.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { StoredPrefsInvalid } from '../prefs/store.ts';
import {
  approve,
  generate,
  options,
  readWeek,
  sample,
  type SampleSeed,
  setGuestsFor,
  swap,
  StoredWeekInvalid,
  type WeekDeps,
  type WeekError,
  WeekGenerateInvalid,
  type WeekOutcome,
  WeekSwapInvalid,
} from '../weeks/service.ts';

export const WEEK_BODY_LIMIT = 16 * 1024;

export interface WeekRouteDeps extends WeekDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The per-person bucket of `GET /sample` (028g AC15); `null` without a DB. */
  sampleLimit: ((personId: string) => Promise<RateLimitResult>) | null;
  /** The sample's keyed seed (028g, ADR-110): never reproducible without the server secret. */
  sampleSeed: SampleSeed;
}

type C = Context<ScopeEnv>;

const STATUS: Record<WeekError, 400 | 404 | 409> = {
  WEEK_OUT_OF_RANGE: 400,
  WEEK_NOT_FOUND: 404,
  MEAL_NOT_FOUND: 404,
  WEEK_STALE: 409,
  NO_RECIPES: 409,
  NOT_AN_OPTION: 409,
  OTHERS_CELL: 409,
};

/** Meal keys are `date:meal:kind:who` or `date:slot:who`; anything longer is no meal of ours. */
const MAX_KEY = 120;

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
    else if (e instanceof StoredPrefsInvalid)
      console.error(['prefs_doc_invalid', ...e.codes].join(':'));
    else if (e instanceof WeekGenerateInvalid) console.error('week_generate_invalid');
    else if (e instanceof WeekSwapInvalid) console.error('week_swap_invalid');
    else throw e;
    return c.json({ error: 'internal' }, 500);
  }
}

function answer(c: C, r: WeekOutcome, ok: 200 | 201 = 200): Response {
  if (!r.ok) return c.json({ code: r.code }, STATUS[r.code]);
  return c.json(
    {
      week: r.week,
      ...(r.undo === undefined ? {} : { undo: r.undo }),
      ...(r.adopted === undefined ? {} : { adopted: r.adopted }),
    },
    ok,
  );
}

export function weekRoutes({ requireScope, sampleLimit, sampleSeed, ...deps }: WeekRouteDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });
  app.use('*', requireScope);

  // 028g: the onboarding sample week (registered before `/:start`). A dry run that stores nothing;
  // shared cells as names only, limited per person.
  app.get('/sample', async (c) => {
    if (sampleLimit) {
      const hit = await sampleLimit(c.var.sdb.scope.personId);
      if (!hit.ok) {
        c.header('retry-after', String(hit.retryAfterS));
        return c.json({ code: 'RATE_LIMITED' }, 429);
      }
    }
    return guarded(c, async () => c.json(await sample(c.var.sdb, deps, sampleSeed)));
  });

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

  // 033d: swap options and the swap write. A key the caller may not swap (unknown, or another
  // member's individual cell, lunch box or personal meal) is the same 404 `MEAL_NOT_FOUND`.
  app.get('/:start/meals/:key/options', (c) =>
    guarded(c, async () => {
      const key = c.req.param('key');
      const r =
        key.length > MAX_KEY
          ? ({ ok: false, code: 'MEAL_NOT_FOUND' } as const)
          : await options(c.var.sdb, c.req.param('start'), key, deps);
      if (!r.ok) return c.json({ code: r.code }, STATUS[r.code]);
      return c.json({ options: r.options });
    }),
  );

  app.patch('/:start/meals/:key', limit, (c) =>
    guarded(c, async () => {
      const body = await readBody(c, ['recipeId', 'rev']);
      if (
        !body ||
        !isRev(body.rev) ||
        typeof body.recipeId !== 'string' ||
        body.recipeId.length === 0 ||
        body.recipeId.length > MAX_KEY
      )
        return c.json({ code: 'INVALID_BODY' }, 400);
      const key = c.req.param('key');
      if (key.length > MAX_KEY) return c.json({ code: 'MEAL_NOT_FOUND' }, 404);
      return answer(
        c,
        await swap(c.var.sdb, c.req.param('start'), key, body.recipeId, body.rev, deps),
      );
    }),
  );

  // 036: guests of a meal (household data, anonymous). The same opaque 404 for any key the caller
  // may not give guests to.
  app.put('/:start/meals/:key/guests', limit, (c) =>
    guarded(c, async () => {
      const body = await readBody(c, ['rev', 'guests']);
      if (!body || !isRev(body.rev)) return c.json({ code: 'INVALID_BODY' }, 400);
      const parsed =
        body.guests === null ? { ok: true as const, value: null } : parseGuests(body.guests);
      if (!parsed.ok) return c.json({ code: 'INVALID_BODY' }, 400);
      const key = c.req.param('key');
      if (key.length > MAX_KEY) {
        // Same order as the other failures: range and week first, then the opaque meal 404.
        const r = await setGuestsFor(
          c.var.sdb,
          c.req.param('start'),
          '',
          parsed.value,
          body.rev,
          deps,
        );
        return answer(c, r.ok ? { ok: false, code: 'MEAL_NOT_FOUND' } : r);
      }
      return answer(
        c,
        await setGuestsFor(c.var.sdb, c.req.param('start'), key, parsed.value, body.rev, deps),
      );
    }),
  );

  return app;
}
