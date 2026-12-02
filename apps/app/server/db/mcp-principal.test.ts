import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hitMcpRateLimit, MCP_RATE_LIMIT, resolveMcpPrincipal } from './mcp-principal.ts';
import { oauth_client, oauth_consent } from './auth-schema.ts';
import { seedAuthUser } from './test/fixtures.ts';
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
      expect(await resolveMcpPrincipal(t.db, claims, allow)).toBeNull();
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
    expect(ok).toBeNull();
    expect(queries).toHaveLength(1);
  });

  describe('grant clauses (pglite)', () => {
    const IAT = 1_900_000_000;
    const consentAt = new Date((IAT - 100) * 1000);
    let userId: string;
    let email: string;

    async function grant(
      clientId: string,
      scopes: string[],
      createdAt: Date,
      user = userId,
    ): Promise<void> {
      await t.db
        .insert(oauth_client)
        .values({ clientId, redirectUris: ['https://claude.ai/cb'] })
        .onConflictDoNothing();
      await t.db
        .insert(oauth_consent)
        .values({ clientId, userId: user, scopes, createdAt, updatedAt: createdAt });
    }
    const check = (azp: string, allowed = true, iat = IAT) =>
      resolveMcpPrincipal(t.db, { sub: userId, azp, iat }, (e) => allowed && e === email).then(
        (r) => {
          if (r !== null) expect(r).toBe(userId);
          return r !== null;
        },
      );

    it('accepts a consent with prato created at or before iat (positive control)', async () => {
      email = 'grant-ok@example.com';
      userId = await seedAuthUser(t.db, email);
      await grant('client-ok', ['prato', 'offline_access'], consentAt);
      expect(await check('client-ok')).toBe(true);
      expect(await check('client-ok', true, IAT - 100)).toBe(true);
    });

    it('rejects a consent without the prato scope', async () => {
      email = 'grant-scope@example.com';
      userId = await seedAuthUser(t.db, email);
      await grant('client-scope', ['offline_access'], consentAt);
      expect(await check('client-scope')).toBe(false);
    });

    it('rejects a token whose azp is another client than the consent', async () => {
      email = 'grant-azp@example.com';
      userId = await seedAuthUser(t.db, email);
      await grant('client-x', ['prato'], consentAt);
      expect(await check('client-x')).toBe(true);
      expect(await check('client-y')).toBe(false);
    });

    it('rejects a consent created after the token was issued', async () => {
      email = 'grant-late@example.com';
      userId = await seedAuthUser(t.db, email);
      await grant('client-late', ['prato'], new Date((IAT + 5) * 1000));
      expect(await check('client-late')).toBe(false);
    });

    it('rejects a token of a disabled client, and works again once re-enabled (S1)', async () => {
      email = 'grant-disabled@example.com';
      userId = await seedAuthUser(t.db, email);
      await grant('client-disabled', ['prato'], consentAt);
      expect(await check('client-disabled')).toBe(true);
      await t.query(`update oauth_client set disabled = true where client_id = 'client-disabled'`);
      expect(await check('client-disabled')).toBe(false);
      await t.query(`update oauth_client set disabled = false where client_id = 'client-disabled'`);
      expect(await check('client-disabled')).toBe(true);
    });

    it('rejects a user removed from the allowlist', async () => {
      email = 'grant-removed@example.com';
      userId = await seedAuthUser(t.db, email);
      await grant('client-removed', ['prato'], consentAt);
      expect(await check('client-removed')).toBe(true);
      expect(await check('client-removed', false)).toBe(false);
    });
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
