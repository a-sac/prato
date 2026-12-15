/**
 * Request timing (spec 066i): `Server-Timing: app;dur=<ms>` on every response and one content-free
 * log line per request, `{"evt":"api","route":<pattern>,"status":<n>,"ms":<n>}`. The route is the
 * registered pattern (`/api/weeks/:start`), never the URL: no ids, query string, body or header
 * reaches the line. The owner reads p95 from these lines; no test gates on wall-clock time.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { matchedRoutes, routePath } from 'hono/route';

export type TimingLog = (line: string) => void;

export interface TimingOptions {
  /** Monotonic millisecond clock (tests inject a fake one); defaults to `performance.now`. */
  clock?: () => number;
  /** Line sink; `null` (the default) still sets the header but logs nothing. */
  log?: TimingLog | null;
}

/** The pattern of the handler that answered: the last matched non-middleware route. */
function patternOf(c: Context): string {
  const hit = matchedRoutes(c).findLast((r) => r.method !== 'ALL');
  return hit?.path ?? routePath(c, -1);
}

export function apiLogLine(route: string, status: number, ms: number): string {
  return JSON.stringify({ evt: 'api', route, status, ms });
}

export function requestTiming({
  clock = () => performance.now(),
  log = null,
}: TimingOptions = {}): MiddlewareHandler {
  return async (c, next) => {
    const start = clock();
    await next();
    const ms = Math.max(0, Math.round(clock() - start));
    try {
      c.res.headers.set('server-timing', `app;dur=${String(ms)}`);
    } catch {
      // Immutable headers (a proxied Response): the log line below still carries the time.
    }
    log?.(apiLogLine(patternOf(c), c.res.status, ms));
  };
}
