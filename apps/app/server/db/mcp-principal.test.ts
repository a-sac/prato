import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hitMcpRateLimit, MCP_RATE_LIMIT, resolveMcpPrincipal } from './mcp-principal.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';

let t: TestDb;
const queries: string[] = [];

beforeAll(async () => {
  t = await createTestDb({ onQuery: (sql) => queries.push(sql) });
});
afterAll(async () => {
  await t.close();
});

describe('resolveMcpPrincipal (013b)', () => {
  it('rejects malformed claims before any query', async () => {
    queries.length = 0;
    const allow = () => true;
    for (const claims of [
      { sub: 'not-a-uuid', azp: 'c', iat: 1 },
      { sub: "x' or 1=1 --", azp: 'c', iat: 1 },
      { sub: '00000000-0000-4000-8000-000000000000', azp: '', iat: 1 },
      { sub: '00000000-0000-4000-8000-000000000000', azp: 'c', iat: 1.5 },
    ]) {
      expect(await resolveMcpPrincipal(t.db, claims, allow)).toBe(false);
    }
    expect(queries).toEqual([]);
  });

  it('an unknown user or client is not a principal (one query)', async () => {
    queries.length = 0;
    const ok = await resolveMcpPrincipal(
      t.db,
      { sub: '00000000-0000-4000-8000-000000000000', azp: 'https://claude.ai/x', iat: 2e9 },
      () => true,
    );
    expect(ok).toBe(false);
    expect(queries).toHaveLength(1);
  });
});

describe('hitMcpRateLimit (013b)', () => {
  const user = '00000000-0000-4000-8000-0000000000aa';
  const t0 = Date.UTC(2030, 0, 1);

  it('is atomic under concurrency: exactly max calls pass in one window', async () => {
    const results = await Promise.all(
      Array.from({ length: MCP_RATE_LIMIT.max + 10 }, () => hitMcpRateLimit(t.db, user, t0)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(MCP_RATE_LIMIT.max);
    expect(results.filter((r) => !r.ok)).toEqual(
      Array.from({ length: 10 }, () => ({ ok: false, retryAfterS: 60 })),
    );
  });

  it('counts per user and restarts once the window has passed', async () => {
    expect(await hitMcpRateLimit(t.db, user, t0 + 59_500)).toEqual({ ok: false, retryAfterS: 1 });
    expect(await hitMcpRateLimit(t.db, '00000000-0000-4000-8000-0000000000bb', t0)).toEqual({
      ok: true,
    });
    expect(await hitMcpRateLimit(t.db, user, t0 + 60_000)).toEqual({ ok: true });
    const [row] = await t.query<{ count: number }>(
      `select count from auth_rate_limit where key = 'mcp:${user}'`,
    );
    expect(row?.count).toBe(1);
  });
});
