/**
 * Household context routes (spec 029b AC6–AC10): the shared document at `/api/household/context`
 * and the caller's private one at `/api/me/context`. Data access only through `c.var.sdb` and the
 * context store. Responses are `{ context, rev[, week] }`: never row ids or timestamps.
 */
import { type IsoDate, isIsoDate, MAX_ISSUES, resolveWeek, weekStart } from '@prato/domain';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  readHouseholdContext,
  readPersonContext,
  StoredContextInvalid,
  type WriteDeps,
  type WriteResult,
  writeHouseholdOps,
  writePersonOps,
} from '../context/store.ts';
import type { ScopedDb } from '../db/scoped.ts';
import type { ScopeEnv } from '../http/scope.ts';

export interface ContextDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The household's calendar date now (Europe/Lisbon). */
  today: () => IsoDate;
  newId: () => string;
}

export const CONTEXT_BODY_LIMIT = 64 * 1024;

const BAD_OPS = { code: 'CONTEXT_INVALID', issues: [{ code: 'badShape', path: 'ops' }] } as const;

type C = Context<ScopeEnv>;

const noStore: MiddlewareHandler<ScopeEnv> = async (c, next) => {
  c.header('cache-control', 'no-store');
  await next();
};

const limit = bodyLimit({
  maxSize: CONTEXT_BODY_LIMIT,
  onError: (c) => {
    c.header('cache-control', 'no-store');
    return c.json({ code: 'PAYLOAD_TOO_LARGE' }, 413);
  },
});

/** The `ops` array of a JSON object body; every other key is ignored (012 AC2). */
async function readOps(c: C): Promise<unknown[] | null> {
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text()) as unknown;
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const ops: unknown = Object.hasOwn(body, 'ops') ? (body as { ops: unknown }).ops : undefined;
  return Array.isArray(ops) ? ops : null;
}

/** A stored document that fails to load: 500, logged as codes only, never overwritten. */
async function guarded(c: C, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof StoredContextInvalid)) throw e;
    console.error(['context_doc_invalid', ...e.codes].join(':'));
    return c.json({ error: 'internal' }, 500);
  }
}

function written<T>(c: C, r: WriteResult<T>): Response {
  if (r.ok) return c.json({ context: r.context, rev: r.rev });
  if (r.code === 'conflict') return c.json({ code: 'CONTEXT_CONFLICT' }, 409);
  // The domain already caps issues; slicing again keeps the response bounded (AC9) regardless.
  return c.json({ code: 'CONTEXT_INVALID', issues: r.issues.slice(0, MAX_ISSUES) }, 400);
}

function opsRoute(
  write: (sdb: ScopedDb, ops: unknown, d: WriteDeps) => Promise<WriteResult<unknown>>,
  { today, newId }: ContextDeps,
  prepare?: (sdb: ScopedDb, ops: unknown[]) => Promise<Partial<WriteDeps>>,
) {
  return (c: C) =>
    guarded(c, async () => {
      const ops = await readOps(c);
      if (!ops) return c.json(BAD_OPS, 400);
      const sdb: ScopedDb = c.var.sdb;
      return written(
        c,
        await write(sdb, ops, { today: today(), newId, ...(await prepare?.(sdb, ops)) }),
      );
    });
}

export function contextRoutes(deps: ContextDeps) {
  const { requireScope, today } = deps;
  const app = new Hono<ScopeEnv>();

  app.get('/household/context', noStore, requireScope, (c) =>
    guarded(c, async () => {
      const start = c.req.query('start') ?? weekStart(today());
      if (!isIsoDate(start)) {
        return c.json(
          { code: 'CONTEXT_INVALID', issues: [{ code: 'badDate', path: 'start' }] },
          400,
        );
      }
      const { sdb } = c.var;
      const day = today();
      const [household, own, members] = await Promise.all([
        readHouseholdContext(sdb, day),
        readPersonContext(sdb, day),
        sdb.members(),
      ]);
      const week = resolveWeek({
        household: household.context,
        memberIds: members.map((m) => m.id),
        start,
        own: { viewerId: sdb.scope.personId, context: own.context },
      });
      return c.json({ context: household.context, rev: household.rev, week });
    }),
  );

  app.post(
    '/household/context/ops',
    noStore,
    requireScope,
    limit,
    opsRoute(writeHouseholdOps, deps, async (sdb, ops) => {
      const names = ops.some(
        (o) => typeof o === 'object' && o !== null && (o as { op?: unknown }).op === 'setMainStore',
      );
      if (!names) return {};
      const rows = await sdb.shared.select('store', { where: (t, o) => o.isNull(t.archivedAt) });
      return { storeIds: rows.map((r) => r.id) };
    }),
  );

  app.get('/me/context', noStore, requireScope, (c) =>
    guarded(c, async () => {
      const { context, rev } = await readPersonContext(c.var.sdb, today());
      return c.json({ context, rev });
    }),
  );

  app.post('/me/context/ops', noStore, requireScope, limit, opsRoute(writePersonOps, deps));

  return app;
}
