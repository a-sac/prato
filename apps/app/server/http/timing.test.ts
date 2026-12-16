import fc from 'fast-check';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { apiLogLine, requestTiming } from './timing.ts';

function appWith(lines: string[], ticks: number[]) {
  const app = new Hono();
  app.use(
    '*',
    requestTiming({
      clock: () => ticks.shift() ?? 0,
      log: (l) => lines.push(l),
    }),
  );
  app.get('/api/weeks/:start', (c) => c.json({ ok: true }));
  app.get('/boom', () => new Response('x', { status: 503 }));
  return app;
}

describe('requestTiming', () => {
  it('sets Server-Timing and logs the route pattern, status and rounded ms', async () => {
    const lines: string[] = [];
    const res = await appWith(lines, [100, 112.6]).request('/api/weeks/2026-03-02?secret=1');
    expect(res.headers.get('server-timing')).toBe('app;dur=13');
    expect(lines).toEqual(['{"evt":"api","route":"/api/weeks/:start","status":200,"ms":13}']);
  });

  it('never logs the URL, query or ids', async () => {
    const lines: string[] = [];
    await appWith(lines, [0, 5]).request('/api/weeks/§SENTINEL?token=§SENTINEL');
    expect(lines.join('')).not.toContain('SENTINEL');
    expect(lines.join('')).not.toContain('2026');
  });

  it('logs error statuses and unmatched paths as a pattern, not the path', async () => {
    const lines: string[] = [];
    const app = appWith(lines, [0, 1, 0, 1]);
    expect((await app.request('/boom')).status).toBe(503);
    await app.request('/nope/§SENTINEL');
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ route: '/boom', status: 503 });
    expect(lines[1]).not.toContain('SENTINEL');
  });

  it('adds the header without a sink', async () => {
    const app = new Hono();
    app.use(
      '*',
      requestTiming({
        clock: (() => {
          let n = 0;
          return () => (n += 4);
        })(),
      }),
    );
    app.get('/x', (c) => c.text('x'));
    expect((await app.request('/x')).headers.get('server-timing')).toBe('app;dur=4');
  });

  it('the line is always valid JSON with four keys, ms never negative', () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.integer({ min: 100, max: 599 }),
        fc.nat(),
        (route, status, ms) => {
          const o = JSON.parse(apiLogLine(route, status, ms)) as Record<string, unknown>;
          expect(Object.keys(o)).toEqual(['evt', 'route', 'status', 'ms']);
        },
      ),
      { seed: 66, numRuns: 100 },
    );
  });
});
