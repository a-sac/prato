/**
 * `/api/me/measurements*`, `/api/me/estimate-profile` and `/api/me/estimates*` (spec 025b1): the
 * caller's own body measurements, estimate profile and estimated targets. Behind `requireSession`
 * + `requireScope`; every read and write goes through `c.var.sdb.own` via
 * `server/measurements/store.ts`, so there is no person id in path, query or body (a forged one is
 * ignored). Errors carry codes, paths and numbers only, and nothing here logs a value. Marking an
 * estimate as reviewed by the dietitian is app-only (ADR-038).
 */
import type { IsoDate } from '@prato/domain';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { INVALID_BODY, jsonBodyLimit, readJsonBody } from '../http/body.ts';
import type { ScopeEnv } from '../http/scope.ts';
import {
  currentEstimate,
  deleteMeasurement,
  listMeasurements,
  MEASUREMENTS_DEFAULT_LIMIT,
  MEASUREMENTS_MAX_LIMIT,
  putMeasurement,
  putProfile,
  readProfile,
  setReview,
  type StoreIssue,
} from '../measurements/store.ts';

export const MEASUREMENTS_BODY_LIMIT = 16 * 1024;

export interface MeasurementsDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  /** The household's calendar day (Europe/Lisbon), injected. */
  today: () => IsoDate;
}

const limit = jsonBodyLimit(MEASUREMENTS_BODY_LIMIT);

const measurementInvalid = (c: Context, issues: readonly StoreIssue[]) =>
  c.json({ code: 'MEASUREMENT_INVALID', issues }, 400);
const profileInvalid = (c: Context, issues: readonly StoreIssue[]) =>
  c.json({ code: 'PROFILE_INVALID', issues }, 400);
const BAD_SHAPE: readonly StoreIssue[] = [{ code: 'badShape', path: '' }];

/** `?limit=`: an integer 1–400, default 90. */
function parseLimit(raw: string | undefined): number | null {
  if (raw === undefined) return MEASUREMENTS_DEFAULT_LIMIT;
  if (!/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= MEASUREMENTS_MAX_LIMIT ? n : null;
}

function scopedApp(requireScope: MiddlewareHandler<ScopeEnv>) {
  const app = new Hono<ScopeEnv>();
  app.use('*', requireScope);
  app.use('*', async (c, next) => {
    c.header('cache-control', 'no-store');
    await next();
  });
  return app;
}

/** Three apps, mounted at `/me/measurements`, `/me/estimate-profile` and `/me/estimates`. */
export function measurementRoutes({ requireScope, today }: MeasurementsDeps) {
  const measurements = scopedApp(requireScope);
  measurements.get('/', async (c) => {
    const n = parseLimit(c.req.query('limit'));
    if (n === null) {
      return measurementInvalid(c, [
        { code: 'outOfBounds', path: 'limit', params: { min: 1, max: MEASUREMENTS_MAX_LIMIT } },
      ]);
    }
    return c.json({ entries: await listMeasurements(c.var.sdb, n) });
  });

  measurements.put('/:date', limit, async (c) => {
    const body = await readJsonBody(c.req.raw);
    if (body === INVALID_BODY) return measurementInvalid(c, BAD_SHAPE);
    const r = await putMeasurement(c.var.sdb, c.req.param('date'), body, today(), 'app');
    return r.ok ? c.json({ entry: r.value }, 200) : measurementInvalid(c, r.issues);
  });

  // 204 whether or not there was an entry that day.
  measurements.delete('/:date', async (c) => {
    const done = await deleteMeasurement(c.var.sdb, c.req.param('date'));
    return done ? c.body(null, 204) : measurementInvalid(c, [{ code: 'badDate', path: 'date' }]);
  });

  const estimateProfile = scopedApp(requireScope);
  estimateProfile.get('/', async (c) => c.json({ profile: await readProfile(c.var.sdb, today()) }));

  estimateProfile.put('/', limit, async (c) => {
    const body = await readJsonBody(c.req.raw);
    if (body === INVALID_BODY) return profileInvalid(c, BAD_SHAPE);
    const r = await putProfile(c.var.sdb, body, today());
    return r.ok ? c.json({ profile: r.value }, 200) : profileInvalid(c, r.issues);
  });

  const estimates = scopedApp(requireScope);
  estimates.get('/', async (c) => c.json(await currentEstimate(c.var.sdb, today())));

  // App session only: the person's own claim that their dietitian reviewed the estimate.
  estimates.post('/review', limit, async (c) => {
    const body = await readJsonBody(c.req.raw);
    const ok =
      typeof body === 'object' &&
      body !== null &&
      !Array.isArray(body) &&
      Object.keys(body).length === 1 &&
      typeof (body as { confirmed?: unknown }).confirmed === 'boolean';
    if (!ok) return c.json({ code: 'REVIEW_INVALID' }, 400);
    const confirmed = (body as { confirmed: boolean }).confirmed;
    const r = await setReview(c.var.sdb, confirmed, today());
    return r.ok ? c.json(r.value, 200) : c.json({ code: 'NO_ESTIMATE' }, 409);
  });

  return { measurements, estimateProfile, estimates };
}
