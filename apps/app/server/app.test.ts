import { describe, expect, it, vi } from 'vitest';
import { createApp, DB_PROBE_DOWN_TTL_MS, DB_PROBE_TTL_MS } from './app.js';
import { createTestAuthApp, ORIGIN, sessionCookie, USER_A } from './auth/test/harness.ts';
import { createTestDb } from './db/test/pglite.ts';

describe('createApp', () => {
  it('sets Server-Timing on /api and /mcp and logs content-free lines only when given a sink', async () => {
    const lines: string[] = [];
    const logged = createApp({ commit: 'x', db: null, auth: null, log: (l) => lines.push(l) });
    for (const path of ['/api/health', '/mcp', '/api/missing/§SENTINEL?q=§SENTINEL']) {
      const res = await logged.request(path);
      expect(res.headers.get('server-timing')).toMatch(/^app;dur=\d+$/);
    }
    expect(lines).toHaveLength(3);
    expect(
      lines.every((l) => /^\{"evt":"api","route":"[^"]*","status":\d+,"ms":\d+\}$/.test(l)),
    ).toBe(true);
    expect(lines.join('')).not.toContain('SENTINEL');
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ route: '/api/health', status: 200 });
    // No sink: the header stays, nothing is logged.
    const quiet = await createApp({ commit: 'x', db: null, auth: null }).request('/api/health');
    expect(quiet.headers.get('server-timing')).not.toBeNull();
  });

  it('GET /api/health returns status, domain check, commit and db (unconfigured)', async () => {
    const res = await createApp({ commit: 'abc1234', db: null, auth: null }).request('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['auth', 'commit', 'db', 'domain', 'status']);
    expect(body).toEqual({
      status: 'ok',
      domain: 'ok',
      commit: 'abc1234',
      db: 'unconfigured',
      auth: 'unconfigured',
    });
  });

  it('GET /api/health reports db ok on a migrated database', async () => {
    const t = await createTestDb();
    try {
      const res = await createApp({ commit: 'x', db: t.db, auth: null }).request('/api/health');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({
        status: 'ok',
        domain: 'ok',
        commit: 'x',
        db: 'ok',
        auth: 'unconfigured',
      });
    } finally {
      await t.close();
    }
  });

  it('GET /api/health stays live and leaks no error text when the db is down', async () => {
    const t = await createTestDb();
    await t.close();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await createApp({ commit: 'x', db: t.db, auth: null }).request('/api/health');
    expect(spy.mock.calls).toEqual([['db_probe_down']]);
    spy.mockRestore();
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      status: 'ok',
      domain: 'ok',
      commit: 'x',
      db: 'down',
      auth: 'unconfigured',
    });
    expect(text).not.toMatch(/closed|error|PGlite|\d{5}/i);
  });

  it('GET /api/health probes the db at most once per TTL window, even under concurrency', async () => {
    const t = await createTestDb();
    try {
      const execute = vi.spyOn(t.db, 'execute');
      let clock = 1_000_000;
      const app = createApp({ commit: 'x', db: t.db, auth: null, now: () => clock });
      const burst = await Promise.all(
        Array.from({ length: 20 }, async () => app.request('/api/health')),
      );
      expect(execute).toHaveBeenCalledOnce();
      for (const res of burst) expect(((await res.json()) as { db: string }).db).toBe('ok');

      clock += DB_PROBE_TTL_MS - 1;
      await app.request('/api/health');
      expect(execute).toHaveBeenCalledOnce();

      clock += 1;
      await app.request('/api/health');
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      await t.close();
    }
  });

  it('GET /api/health reuses a down result only for the shorter down TTL', async () => {
    const t = await createTestDb();
    await t.close();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const execute = vi.spyOn(t.db, 'execute');
      let clock = 1_000_000;
      const app = createApp({ commit: 'x', db: t.db, auth: null, now: () => clock });
      const first = await app.request('/api/health');
      expect(((await first.json()) as { db: string }).db).toBe('down');
      expect(execute).toHaveBeenCalledOnce();

      clock += DB_PROBE_DOWN_TTL_MS - 1;
      await app.request('/api/health');
      expect(execute).toHaveBeenCalledOnce();

      clock += 1;
      await app.request('/api/health');
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('GET /api/health reports auth ok when auth is configured', async () => {
    const t = await createTestDb();
    try {
      const auth = {
        environment: 'local' as const,
        secret: 'x'.repeat(32),
        allowedEmails: ['a@example.com'],
        baseURL: 'https://prato.example',
        trustedOrigins: ['https://prato.example'],
      };
      const res = await createApp({ commit: 'x', db: t.db, auth }).request('/api/health');
      expect(await res.json()).toEqual({
        status: 'ok',
        domain: 'ok',
        commit: 'x',
        db: 'ok',
        auth: 'ok',
      });
    } finally {
      await t.close();
    }
  });

  it('unknown /api paths are deny-by-default: 503 unconfigured, 401 anonymous, 404 signed in', async () => {
    const unconfigured = await createApp({ commit: 'x', db: null, auth: null }).request(
      '/api/nope',
    );
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toEqual({ error: 'auth_unconfigured' });

    const t = await createTestDb();
    try {
      const h = createTestAuthApp(t.db);
      const anonymous = await h.app.request(`${ORIGIN}/api/nope`);
      expect(anonymous.status).toBe(401);
      expect(await anonymous.json()).toEqual({ error: 'unauthenticated' });

      const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
      const res = await h.app.request(`${ORIGIN}/api/nope`, { headers: { cookie } });
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(await res.json()).toEqual({ error: 'not_found' });
    } finally {
      await t.close();
    }
  });

  it('thrown errors return a generic JSON 500 with no leak', async () => {
    const t = await createTestDb();
    try {
      const h = createTestAuthApp(t.db);
      h.app.get('/api/boom', () => {
        throw new Error('secret detail');
      });
      const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const res = await h.app.request(`${ORIGIN}/api/boom`, { headers: { cookie } });
      expect(spy).toHaveBeenCalledOnce();
      spy.mockRestore();
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: 'internal' });
      expect(text).not.toContain('secret');
      expect(text).not.toContain('at ');
    } finally {
      await t.close();
    }
  });

  it('013 AC4: root app serves /api, OAuth discovery and /mcp (013b); anything else is a JSON 404', async () => {
    const t = await createTestDb();
    try {
      const h = createTestAuthApp(t.db);
      expect((await h.app.request(`${ORIGIN}/api/health`)).status).toBe(200);
      expect(
        (await h.app.request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)).status,
      ).toBe(200);
      expect((await h.app.request(`${ORIGIN}/mcp`)).status).toBe(405);
      for (const p of ['/.well-known/security.txt', '/.well-known/', '/mcp/x', '/entrar', '/']) {
        const res = await h.app.request(`${ORIGIN}${p}`);
        expect(res.status, p).toBe(404);
        expect(await res.json()).toEqual({ error: 'not_found' });
      }
    } finally {
      await t.close();
    }
  });

  it('013 AC4: with auth unconfigured, OAuth discovery is a 404 (no authorization server)', async () => {
    const app = createApp({ commit: 'x', db: null, auth: null });
    for (const p of [
      '/.well-known/oauth-authorization-server/api/auth',
      '/.well-known/oauth-protected-resource',
    ]) {
      expect((await app.request(p)).status, p).toBe(404);
    }
  });
});
