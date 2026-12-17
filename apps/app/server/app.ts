import { localIsoDate, nextFloat, seedRng } from '@prato/domain';
import { type Context, Hono } from 'hono';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { createAuth, type CreateAuthOptions, mcpResource } from './auth/auth.ts';
import { type AuthConfig, isAllowedEmail } from './auth/config.ts';
import { readConsentInfo } from './auth/consent-info.ts';
import { mountAuth } from './auth/http.ts';
import { mcpGate } from './auth/mcp-gate.ts';
import { wellKnownRoutes } from './auth/well-known.ts';
import { type DbProbe, LATEST_MIGRATION_WHEN, probeDb, type ProbePool } from './db/health.ts';
import {
  hitMcpRateLimit,
  hitSampleRateLimit,
  hitShoppingRateLimit,
  resolveMcpPrincipal,
} from './db/mcp-principal.ts';
import { type Me, readMe } from './db/me.ts';
import { findConsentClient } from './db/oauth-clients.ts';
import { grantsFor, refreshGrantAllowed } from './db/oauth-grants.ts';
import { onboardingFor } from './db/onboarding.ts';
import { HOUSEHOLD_TIME_ZONE, mcpScopeResolver, scopeResolver } from './db/scoped.ts';
import type { Db } from './db/types.ts';
import { errorLogLine } from './http/errors.ts';
import { originGuard } from './http/origin.ts';
import { requestTiming, type TimingLog } from './http/timing.ts';
import { provideGrants, provideOnboarding, requireScope } from './http/scope.ts';
import { authSessionGate, requireSession, type SessionEnv } from './http/session.ts';
import { claudeRoutes } from './routes/claude.ts';
import { contextRoutes } from './routes/context.ts';
import { householdRoutes } from './routes/household.ts';
import { householdInviteRoutes, inviteAcceptRoutes } from './routes/invite.ts';
import { measurementRoutes } from './routes/measurements.ts';
import { meRoutes } from './routes/me.ts';
import { oauthRoutes } from './routes/oauth.ts';
import { planRoutes } from './routes/plan.ts';
import { planFitRoutes } from './routes/plan-fit.ts';
import { prefsRoutes } from './routes/prefs.ts';
import { productRoutes } from './routes/products.ts';
import { priceRoutes } from './routes/prices.ts';
import { storeRoutes } from './routes/stores.ts';
import { recipeBankRoutes } from './routes/recipe-bank.ts';
import { tasteRoutes } from './routes/taste.ts';
import { shoppingRoutes } from './routes/shopping.ts';
import { recipeRoutes } from './routes/recipes.ts';
import { weekRoutes } from './routes/weeks.ts';
import { foodReference } from './foods/catalog.ts';
import { supplementRoutes } from './routes/supplements.ts';
import { mcpRoutes } from './mcp/routes.ts';

import type { FoodReference } from './foods/catalog.ts';
import { preparedBank } from './recipes/bank.ts';
import { keyedSampleSeed } from './weeks/service.ts';
import type { PreparedRecipe } from './recipes/store.ts';

export interface AppOptions {
  commit: string;
  /** `null` when no database is configured (local dev, CI, the build smoke). */
  db: Db | null;
  /** `null` when auth env is missing or invalid; auth also needs `db`. */
  auth: AuthConfig | null;
  /** Test seam for Better Auth (counting hasher). */
  authOptions?: CreateAuthOptions;
  /** Pool for the health probe (deployed API); without it the probe runs through `db`. */
  pool?: ProbePool;
  /** Clock for the probe cache; defaults to `Date.now`. */
  now?: () => number;
  /**
   * Wall clock for invites and onboarding (012a) and calendar logic (the household's "today",
   * 029b); tests inject a fake one. Defaults to `new Date()`.
   */
  clock?: () => Date;
  /** Id source for new context entries (029b); defaults to `crypto.randomUUID`. */
  newId?: () => string;
  /** Test seam: the food catalog and allergen map for `/api/recipes` and `/api/weeks`. */
  recipeReference?: () => FoodReference;
  /** Seed source for week generation (033b); defaults to a random uint32. */
  newSeed?: () => number;
  /**
   * Bank ideas "Gerar semana" may propose (027e, ADR-109): bank id -> prepared entry. Defaults to the committed
   * bank (`preparedBank`); tests inject a synthetic one.
   */
  weekBank?: () => ReadonlyMap<string, PreparedRecipe>;
  /** Sink for the content-free `evt: api` line (066i); `Server-Timing` is always set. Off by default. */
  log?: TimingLog;
}

/** Membership in the food catalog, built once on first use. */
function catalogHas(reference: () => FoodReference): (foodId: string) => boolean {
  let ids: ReadonlySet<string> | undefined;
  return (foodId) => (ids ??= new Set(reference().catalog.map((c) => c.id))).has(foodId);
}

function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
}

export { HOUSEHOLD_TIME_ZONE };

const DB_PROBE_TIMEOUT_MS = 3000;
/**
 * `/api/health` is public: the probe is single-flight and its result is reused for this long, so
 * anonymous traffic causes at most one DB round-trip per window and cannot drain the shared pool.
 */
export const DB_PROBE_TTL_MS = 30_000;
/** A `down` result (possibly a one-off 3 s timeout) is reused only this long, so a blip does not stick. */
export const DB_PROBE_DOWN_TTL_MS = 5_000;

export function createApp({
  commit,
  db,
  auth,
  authOptions,
  pool,
  now = Date.now,
  clock = () => new Date(),
  newId = () => crypto.randomUUID(),
  recipeReference,
  newSeed = randomSeed,
  weekBank = () => preparedBank(),
  log,
}: AppOptions) {
  const app = new Hono<SessionEnv>().basePath('/api');
  const root = new Hono();
  root.use('*', requestTiming({ clock: () => performance.now(), log: log ?? null }));
  // One Better Auth instance per app instance (per serverless instance in production).
  const authInstance = db && auth ? createAuth(db, auth, authOptions) : null;
  const authConfig = authInstance ? auth : null;
  let cached: { at: number; ttl: number; probe: Promise<DbProbe> } | null = null;

  function probeCached(d: Db): Promise<DbProbe> {
    const t = now();
    if (!cached || t - cached.at >= cached.ttl) {
      const entry = {
        at: t,
        ttl: DB_PROBE_TTL_MS,
        probe: probeDb(
          d,
          { expectedWhen: LATEST_MIGRATION_WHEN, timeoutMs: DB_PROBE_TIMEOUT_MS },
          pool,
        ),
      };
      void entry.probe.then((r) => {
        if (r === 'down') entry.ttl = DB_PROBE_DOWN_TTL_MS;
      });
      cached = entry;
    }
    return cached.probe;
  }

  // Order matters (spec 011a): origin guard on everything, then the public routes, then the
  // session gate, then every app route. Routes registered after `requireSession` are protected.
  app.use('*', originGuard(authConfig));

  app.get('/health', async (c) => {
    const [value] = nextFloat(seedRng(1));
    const dbStatus = db ? await probeCached(db) : 'unconfigured';
    c.header('cache-control', 'no-store');
    return c.json({
      status: 'ok',
      domain: value >= 0 && value < 1 ? 'ok' : 'fail',
      commit,
      db: dbStatus,
      auth: authInstance ? 'ok' : 'unconfigured',
    });
  });

  app.route(
    '/auth',
    mountAuth(
      authInstance && authConfig && db
        ? {
            handler: authInstance.handler,
            gate: authSessionGate(authInstance, authConfig),
            sessionUserId: async (headers) =>
              headers.get('cookie')
                ? ((
                    await authInstance.api.getSession({
                      headers,
                      query: { disableRefresh: true },
                    })
                  )?.user.id ?? null)
                : null,
            mcpResource: mcpResource(authConfig),
            refreshGrantAllowed: (token) => refreshGrantAllowed(db, token),
          }
        : null,
    ),
  );

  app.use('*', requireSession(authInstance, authConfig));
  // Routes get capabilities (spec 012), never `db`: the scoped data access and onboarding.
  const scoped = requireScope(db ? scopeResolver(db, clock) : null);
  const onboarding = provideOnboarding(db ? onboardingFor(db, clock) : null);
  app.route(
    '/me/claude',
    claudeRoutes({ provideGrants: provideGrants(db ? grantsFor(db) : null) }),
  );
  app.route(
    '/me/supplements',
    supplementRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
    }),
  );
  const body = measurementRoutes({
    requireScope: scoped,
    today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
  });
  app.route('/me/measurements', body.measurements);
  app.route('/me/estimate-profile', body.estimateProfile);
  app.route('/me/estimates', body.estimates);
  app.route(
    '/me/plan-fit',
    planFitRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
    }),
  );
  app.route(
    '/me/food-prefs',
    prefsRoutes({ requireScope: scoped, isFood: catalogHas(recipeReference ?? foodReference) }),
  );
  app.route(
    '/me/taste',
    tasteRoutes({
      requireScope: scoped,
      reference: recipeReference ?? foodReference,
      bank: weekBank,
    }),
  );
  app.route(
    '/me/plan',
    planRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
      clock,
    }),
  );
  app.route(
    '/me',
    meRoutes({
      readMe: (userId): Promise<Me> =>
        db ? readMe(db, userId) : Promise.reject(new Error('db_unconfigured')),
      requireScope: scoped,
    }),
  );
  app.route(
    '/',
    contextRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
      newId,
    }),
  );
  app.route(
    '/household/invite',
    householdInviteRoutes({ requireScope: scoped, onboarding, config: authConfig }),
  );
  app.route('/household', householdRoutes({ requireScope: scoped, onboarding }));
  app.route('/invites', inviteAcceptRoutes({ onboarding }));
  app.route(
    '/oauth',
    oauthRoutes({
      consentInfo:
        db && authInstance
          ? async (query) => {
              const { secret } = await authInstance.$context;
              return readConsentInfo(query, {
                verify: (q) => verifyOAuthQueryParams(q, secret),
                findClient: (id) => findConsentClient(db, id),
              });
            }
          : null,
    }),
  );
  app.route(
    '/products',
    productRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
    }),
  );
  app.route(
    '/stores',
    storeRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
    }),
  );
  app.route(
    '/prices',
    priceRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
    }),
  );
  app.route(
    '/shopping',
    shoppingRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
      now: () => clock().getTime(),
      limit: db ? (personId, nowMs) => hitShoppingRateLimit(db, personId, nowMs) : null,
      bank: weekBank,
    }),
  );
  app.route(
    '/recipes',
    recipeRoutes({
      requireScope: scoped,
      ...(recipeReference ? { reference: recipeReference } : {}),
    }),
  );
  app.route(
    '/recipe-bank',
    recipeBankRoutes({
      requireScope: scoped,
      ...(recipeReference ? { reference: recipeReference } : {}),
    }),
  );
  app.route(
    '/weeks',
    weekRoutes({
      requireScope: scoped,
      today: () => localIsoDate(clock().getTime(), HOUSEHOLD_TIME_ZONE),
      newSeed,
      reference: recipeReference ?? foodReference,
      bank: weekBank,
      sampleLimit: db ? (personId) => hitSampleRateLimit(db, personId, clock().getTime()) : null,
      // 028g (ADR-110): keyed with the Better Auth secret; without auth, a per-instance random key.
      sampleSeed: keyedSampleSeed(authConfig?.secret ?? crypto.getRandomValues(new Uint8Array(32))),
    }),
  );

  const onError = (err: Error, c: Context): Response => {
    // Name and SQLSTATE only: a query error's message carries the SQL and its bound params (012 AC10).
    console.error(errorLogLine(err));
    c.header('cache-control', 'no-store');
    return c.json({ error: 'internal' }, 500);
  };
  app.onError(onError);

  // MCP (013b): bearer-token gate, then the SDK. Never the session cookie or `requireSession`.
  const gate =
    authInstance && authConfig && db
      ? mcpGate(authInstance, authConfig, {
          principal: (claims) =>
            resolveMcpPrincipal(db, claims, (email) => isAllowedEmail(authConfig, email)),
          scope: mcpScopeResolver(db, clock),
          limit: (userId) => hitMcpRateLimit(db, userId, clock().getTime()),
        })
      : null;

  // Root app (013 AC4): `/api` as above, plus OAuth discovery under `/.well-known` (public, no DB,
  // no session, no origin guard: GET only) and `/mcp` (013b). Anything else is a JSON 404.
  root.route('/.well-known', wellKnownRoutes(authConfig));
  root.route('/mcp', mcpRoutes({ gate, clock, timeZone: HOUSEHOLD_TIME_ZONE }));
  root.route('/', app);
  root.notFound((c) => c.json({ error: 'not_found' }, 404));
  root.onError(onError);
  return root;
}
