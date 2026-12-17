/**
 * `/api/me/supplements*` (spec 025f): the caller's own supplements and their daily log. Behind
 * `requireSession` + `requireScope`; every read and write goes through `c.var.sdb.own` via
 * `server/supplements/store.ts`, so there is no person id in path, query or body. Another
 * person's item id answers exactly like an unknown one. Errors carry codes and paths only, and
 * nothing here logs a name, note, dose or review category (025i1). Supplement `source` is app-only (ADR-039).
 */
import { isPrescribed, type IsoDate, type Supplement, todayList } from '@prato/domain';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { INVALID_BODY, readJsonBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import { type ItemReview, reviewerFor } from '../supplements/review.ts';
import {
  createSupplement,
  deleteSupplement,
  listSupplements,
  logsOn,
  sortForList,
  type StoreResult,
  type SupplementIssue,
  updateSupplement,
  windowIssue,
  writeLog,
} from '../supplements/store.ts';

export const SUPPLEMENTS_BODY_LIMIT = 16 * 1024;

export interface SupplementsDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The household's calendar day (Europe/Lisbon), injected. */
  today: () => IsoDate;
}

const limit = bodyLimit({
  maxSize: SUPPLEMENTS_BODY_LIMIT,
  onError: (c) => {
    c.header('cache-control', 'no-store');
    return c.json({ code: 'PAYLOAD_TOO_LARGE' }, 413);
  },
});

/** The API shape of an item: the spec flattened, plus source, prescribed and stoppedOn. */
function toItem(s: Supplement, review: ItemReview) {
  return {
    id: s.id,
    ...s.spec,
    source: s.source,
    prescribed: isPrescribed(s),
    stoppedOn: s.stoppedOn,
    review,
  };
}

type Obj = Record<string, unknown>;

/**
 * The JSON object body with only `allowed` keys, or the issues: malformed JSON or a non-object is
 * one `badShape` at the root, any other key one `unknownKey` at the root, a missing key `badShape`
 * at its path.
 */
async function readObject(
  req: Request,
  allowed: readonly string[],
): Promise<{ ok: true; body: Obj } | { ok: false; issues: SupplementIssue[] }> {
  const raw = await readJsonBody(req);
  if (raw === INVALID_BODY || typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, issues: [{ code: 'badShape', path: '' }] };
  }
  const body = raw as Obj;
  const issues: SupplementIssue[] = [];
  if (Object.keys(body).some((k) => !allowed.includes(k))) {
    issues.push({ code: 'unknownKey', path: '' });
  }
  for (const k of allowed) {
    if (!Object.hasOwn(body, k)) issues.push({ code: 'badShape', path: k });
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, body };
}

const invalid = (c: Context, issues: readonly SupplementIssue[]) =>
  c.json({ code: 'SUPPLEMENT_INVALID', issues }, 400);
const notFound = (c: Context) => c.json({ code: 'NOT_FOUND' }, 404);

function fail(c: Context, r: Exclude<StoreResult<unknown>, { ok: true }>) {
  return r.error === 'notFound' ? notFound(c) : invalid(c, r.issues);
}

export function supplementRoutes({ requireScope, today }: SupplementsDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });

  app.get('/', async (c) => {
    const items = sortForList(await listSupplements(c.var.sdb));
    const review = await reviewerFor(c.var.sdb);
    return c.json({ items: items.map((s) => toItem(s, review(s))) });
  });

  app.get('/today', async (c) => {
    const now = today();
    const date = c.req.query('date') ?? now;
    const issue = windowIssue(date, now);
    if (issue) return invalid(c, [issue]);
    const day = date;
    const [items, logs] = await Promise.all([listSupplements(c.var.sdb), logsOn(c.var.sdb, day)]);
    return c.json({ date: day, dayType: null, entries: todayList(items, logs, day, null) });
  });

  app.post('/', limit, async (c) => {
    const read = await readObject(c.req.raw, ['spec', 'source']);
    if (!read.ok) return invalid(c, read.issues);
    const r = await createSupplement(c.var.sdb, read.body.spec, read.body.source);
    if (!r.ok) return fail(c, r);
    return c.json({ item: toItem(r.value, (await reviewerFor(c.var.sdb))(r.value)) }, 201);
  });

  app.put('/:id', limit, async (c) => {
    const read = await readObject(c.req.raw, ['spec', 'source', 'stoppedOn']);
    if (!read.ok) return invalid(c, read.issues);
    const { spec, source, stoppedOn } = read.body;
    const r = await updateSupplement(
      c.var.sdb,
      c.req.param('id'),
      spec,
      source,
      stoppedOn,
      today(),
    );
    if (!r.ok) return fail(c, r);
    return c.json({ item: toItem(r.value, (await reviewerFor(c.var.sdb))(r.value)) }, 200);
  });

  // 204 always: an unknown or another person's id deletes nothing and answers the same.
  app.delete('/:id', async (c) => {
    await deleteSupplement(c.var.sdb, c.req.param('id'));
    return c.body(null, 204);
  });

  app.put('/:id/log/:date', limit, async (c) => {
    const read = await readObject(c.req.raw, ['status']);
    if (!read.ok) return invalid(c, read.issues);
    const status = read.body.status;
    if (status !== 'taken' && status !== 'skipped') {
      return invalid(c, [{ code: 'badShape', path: 'status' }]);
    }
    const r = await writeLog(
      c.var.sdb,
      { supplementId: c.req.param('id'), date: c.req.param('date'), status },
      today(),
      'app',
    );
    return r.ok ? c.json({ log: r.value }, 200) : fail(c, r);
  });

  app.delete('/:id/log/:date', async (c) => {
    const r = await writeLog(
      c.var.sdb,
      { supplementId: c.req.param('id'), date: c.req.param('date'), status: null },
      today(),
      'app',
    );
    return r.ok ? c.body(null, 204) : fail(c, r);
  });

  return app;
}
