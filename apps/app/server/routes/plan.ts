/**
 * `/api/me/plan*` (spec 023b): the caller's own plan for review. GET reads the active version and
 * the open draft; POST `draft/edits`, `draft/activate` and `draft/discard` change the draft, each
 * guarded by its `rev` (CAS). Behind `requireSession` + `requireScope`; there is no person id in
 * the path or body (strict bodies reject one), and `c.var.sdb` is handed to the store only as a
 * `PlanStoreDb` (no `peer`): plan rows are `self` (ADR-074), so the partner sees nothing.
 * Activation, the human step of safety 2, is only reachable here (AC11). Another person's draft
 * answers exactly like an unknown one. Nothing here logs plan text, a `rev` or an id.
 */
import { type IsoDate, type PlanRulesVersion } from '@prato/domain';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Clock } from '../db/invites.ts';
import { INVALID_BODY, readJsonBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { activateDraftFor } from '../plan-activation/activate.ts';
import { parseActivate, parseDiscard, parsePlanEdit } from '../plan-rules/parse.ts';
import {
  discardDraftFor,
  editDraftFor,
  loadCurrent,
  type PlanStoreDb,
} from '../plan-rules/store.ts';

export const PLAN_BODY_LIMIT = 64 * 1024;

export interface PlanDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The household's calendar day (Europe/Lisbon), injected. */
  today: () => IsoDate;
  /** Write time of drafts and activations. */
  clock: Clock;
}

/** The API view of a version: no row id, no person id. `rev` is the CAS token. */
function view(v: PlanRulesVersion) {
  return {
    version: v.version,
    rev: v.updatedAt,
    source: v.source,
    basedOn: v.basedOn,
    effectiveFrom: v.effectiveFrom,
    activatedAt: v.activatedAt,
    updatedAt: v.updatedAt,
    content: v.content,
  };
}

const limit = bodyLimit({
  maxSize: PLAN_BODY_LIMIT,
  onError: (c) => {
    c.header('cache-control', 'no-store');
    return c.json({ code: 'PAYLOAD_TOO_LARGE' }, 413);
  },
});

/** The parsed body, or the 400 `INVALID_BODY` response (malformed JSON is a root `badShape`). */
async function body<T>(
  c: Context,
  parse: (raw: unknown) => { ok: true; value: T } | { ok: false; issues: readonly unknown[] },
): Promise<{ ok: true; value: T } | { ok: false; res: Response }> {
  const raw = await readJsonBody(c.req.raw);
  const r = parse(raw === INVALID_BODY ? undefined : raw);
  return r.ok ? r : { ok: false, res: c.json({ code: 'INVALID_BODY', issues: r.issues }, 400) };
}

const notFound = (c: Context) => c.json({ code: 'PLAN_DRAFT_NOT_FOUND' }, 404);
const changed = (c: Context) => c.json({ code: 'PLAN_DRAFT_CHANGED' }, 409);
/** A broken invariant: the code only, never content, ids or `rev`. */
function internal(c: Context, code: string) {
  console.error(`plan: ${code}`);
  return c.json({ error: 'internal' }, 500);
}

export function planRoutes({ requireScope, today, clock }: PlanDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });
  /** The store's capability: scope, own rows and transactions; never `peer` or sharing. */
  const store = (c: Context<ScopeEnv>): PlanStoreDb => c.var.sdb;

  app.get('/', async (c) => {
    const current = await loadCurrent(store(c));
    const of = (s: PlanRulesVersion['status']) => {
      const v = current.find((x) => x.status === s);
      return v ? view(v) : null;
    };
    return c.json({ today: today(), active: of('active'), draft: of('draft') });
  });

  app.post('/draft/edits', limit, async (c) => {
    const b = await body(c, parsePlanEdit);
    if (!b.ok) return b.res;
    const r = await editDraftFor(store(c), clock, b.value);
    if (r.ok) return c.json({ draft: view(r.value) });
    switch (r.error) {
      case 'changed':
        return changed(c);
      case 'badIndex':
        return c.json({ code: 'PLAN_BAD_INDEX' }, 400);
      case 'invalid':
        return c.json({ code: 'PLAN_INVALID', issues: r.issues }, 400);
      default:
        return internal(c, r.error);
    }
  });

  app.post('/draft/activate', limit, async (c) => {
    const b = await body(c, parseActivate);
    if (!b.ok) return b.res;
    const r = await activateDraftFor(store(c), clock, today(), b.value);
    if (r.ok) return c.json({ active: view(r.value) });
    switch (r.error) {
      case 'notFound':
        return notFound(c);
      case 'changed':
        return changed(c);
      case 'badDate':
        return c.json({ code: 'PLAN_DATE_INVALID' }, 400);
      case 'beforeActive':
        return c.json({ code: 'PLAN_DATE_BEFORE_ACTIVE', activeFrom: r.activeFrom }, 400);
      case 'invalid':
        return c.json({ code: 'PLAN_INVALID', issues: r.issues }, 400);
      case 'corruptHistory':
        return internal(c, r.error);
    }
  });

  app.post('/draft/discard', limit, async (c) => {
    const b = await body(c, parseDiscard);
    if (!b.ok) return b.res;
    const r = await discardDraftFor(store(c), b.value);
    if (r.ok) return c.body(null, 204);
    return r.error === 'notFound' ? notFound(c) : changed(c);
  });

  return app;
}
