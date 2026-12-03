import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  decideMigrate,
  GUARD_SQL,
  guardedMigrate,
  type MigrateConn,
  type Target,
} from './migrate-guard.ts';
import { migrationsFolder } from './test/pglite.ts';

const runs = { numRuns: 200, seed: 1010 };
/** Every committed migration (the journal), so appending one does not break these tests. */
const MIGRATION_COUNT = (
  JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, 'utf8')) as {
    entries: unknown[];
  }
).entries.length;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const direct = 'postgresql://user:pw@ep-a.eu-central-1.aws.neon.tech/app?sslmode=require';

function okEnv(target: Target) {
  return {
    VERCEL: '1',
    VERCEL_ENV: target,
    VERCEL_GIT_COMMIT_REF: target === 'production' ? 'main' : 'develop',
    DATABASE_URL_UNPOOLED: direct,
  };
}

describe('decideMigrate (AC5)', () => {
  it('skips outside Vercel and on development', () => {
    expect(decideMigrate({})).toEqual({ kind: 'skip' });
    expect(decideMigrate({ ...okEnv('production'), VERCEL: undefined })).toEqual({ kind: 'skip' });
    expect(decideMigrate({ ...okEnv('production'), VERCEL: 'true' })).toEqual({ kind: 'skip' });
    expect(decideMigrate({ ...okEnv('preview'), VERCEL_ENV: 'development' })).toEqual({
      kind: 'skip',
    });
  });

  it.each([undefined, '', 'staging', 'Production'])('fails closed on VERCEL_ENV=%j', (v) => {
    expect(decideMigrate({ ...okEnv('production'), VERCEL_ENV: v })).toEqual({
      kind: 'fail',
      code: 'envUnknown',
    });
  });

  it.each([
    ['production', 'develop'],
    ['production', undefined],
    ['preview', 'main'],
    ['preview', 'feat/x'],
  ] as const)('refuses %s on ref %j', (env, ref) => {
    expect(decideMigrate({ ...okEnv(env), VERCEL_GIT_COMMIT_REF: ref })).toEqual({
      kind: 'fail',
      code: 'refMismatch',
    });
  });

  it.each([undefined, '', 'https://x/y', 'nope'])('needs a direct URL (%j)', (url) => {
    expect(decideMigrate({ ...okEnv('preview'), DATABASE_URL_UNPOOLED: url })).toEqual({
      kind: 'fail',
      code: 'urlMissing',
    });
  });

  it('refuses a pooled host', () => {
    const url = 'postgresql://u:p@ep-a-pooler.eu-central-1.aws.neon.tech/app';
    expect(decideMigrate({ ...okEnv('preview'), DATABASE_URL_UNPOOLED: url })).toEqual({
      kind: 'fail',
      code: 'pooledUrl',
    });
  });

  it('runs with the lowercased host hash and a verify-full URL', () => {
    const d = decideMigrate(okEnv('production'));
    expect(d).toEqual({
      kind: 'run',
      target: 'production',
      url: 'postgresql://user:pw@ep-a.eu-central-1.aws.neon.tech/app?sslmode=verify-full',
      hostSha256: sha('ep-a.eu-central-1.aws.neon.tech'),
    });
  });

  it('D1: any env without VERCEL=1 skips', () => {
    const key = fc.constantFrom(
      'VERCEL',
      'VERCEL_ENV',
      'VERCEL_GIT_COMMIT_REF',
      'DATABASE_URL_UNPOOLED',
      'DATABASE_URL',
    );
    fc.assert(
      fc.property(
        fc.dictionary(key, fc.string()).filter((e) => e.VERCEL !== '1'),
        (env) => {
          expect(decideMigrate(env)).toEqual({ kind: 'skip' });
        },
      ),
      runs,
    );
  });

  it('D2: run only when every condition holds; production↔main, preview↔develop', () => {
    const arb = fc.record({
      VERCEL: fc.constantFrom('1', '0', undefined),
      VERCEL_ENV: fc.constantFrom('production', 'preview', 'development', 'staging', undefined),
      VERCEL_GIT_COMMIT_REF: fc.constantFrom('main', 'develop', 'feat/x', undefined),
      DATABASE_URL_UNPOOLED: fc.constantFrom(
        direct,
        'postgres://u:p@ep-b-pooler.x.neon.tech/app',
        'mysql://u:p@h/db',
        undefined,
      ),
    });
    fc.assert(
      fc.property(arb, (env) => {
        const d = decideMigrate(env);
        const all =
          env.VERCEL === '1' &&
          ((env.VERCEL_ENV === 'production' && env.VERCEL_GIT_COMMIT_REF === 'main') ||
            (env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'develop')) &&
          env.DATABASE_URL_UNPOOLED === direct;
        expect(d.kind === 'run').toBe(all);
        if (d.kind === 'run') expect(d.target).toBe(env.VERCEL_ENV);
        if (env.VERCEL === '1' && env.VERCEL_ENV !== 'development') {
          expect(d.kind).not.toBe('skip');
        }
      }),
      runs,
    );
  });

  it('D3: host hash is 64 hex, case-insensitive, distinct per host; failures leak nothing', () => {
    const label = fc.stringMatching(/^[a-z][a-z0-9]{2,10}$/);
    const secret = fc.stringMatching(/^[A-Za-z0-9]{6,16}$/);
    const flipCase = (s: string, mask: boolean[]) =>
      s.replace(/[a-z]/g, (c, i: number) => (mask[i % mask.length] ? c.toUpperCase() : c));
    fc.assert(
      fc.property(
        label,
        label,
        secret,
        secret,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        fc.constantFrom<Target>('production', 'preview'),
        (h1, h2, user, password, mask, target) => {
          const host = `ep-${h1}.eu-central-1.aws.neon.tech`;
          const url = (h: string) => `postgresql://${user}:${password}@${h}/app`;
          const a = decideMigrate({ ...okEnv(target), DATABASE_URL_UNPOOLED: url(host) });
          const b = decideMigrate({
            ...okEnv(target),
            DATABASE_URL_UNPOOLED: url(flipCase(host, mask)),
          });
          const c = decideMigrate({
            ...okEnv(target),
            DATABASE_URL_UNPOOLED: url(`ep-${h2}.eu-central-1.aws.neon.tech`),
          });
          if (a.kind !== 'run' || b.kind !== 'run' || c.kind !== 'run') throw new Error('no run');
          expect(a.hostSha256).toMatch(/^[0-9a-f]{64}$/);
          expect(b.hostSha256).toBe(a.hostSha256);
          expect(c.hostSha256 === a.hostSha256).toBe(h1 === h2);

          for (const env of [
            { ...okEnv(target), VERCEL_GIT_COMMIT_REF: 'other' },
            { ...okEnv(target), VERCEL_ENV: 'x' },
            { ...okEnv(target), DATABASE_URL_UNPOOLED: url(`ep-${h1}-pooler.neon.tech`) },
          ]) {
            const text = JSON.stringify(
              decideMigrate({ ...env, DATABASE_URL_UNPOOLED: env.DATABASE_URL_UNPOOLED }),
            );
            for (const s of [user, password, host, h1]) expect(text).not.toContain(s);
          }
        },
      ),
      runs,
    );
  });
});

/** In-memory conn that understands exactly the guard's statements. */
function fakeConn(
  claims: Map<string, Target>,
  applied: { n: number; migrated?: boolean },
  pending: { n: number },
) {
  const migrateFn = vi.fn(() => {
    applied.migrated = true;
    applied.n += pending.n;
    pending.n = 0;
    return Promise.resolve();
  });
  const conn: MigrateConn = {
    migrate: migrateFn,
    query: <T>(text: string, params: unknown[] = []): Promise<T[]> => {
      const host = String(params[0]);
      const rows = ((): unknown[] => {
        switch (text) {
          case GUARD_SQL.lock:
          case GUARD_SQL.unlock:
            return [{}];
          case GUARD_SQL.guardTableExists:
          case GUARD_SQL.migrationsTableExists:
            return [{ present: applied.migrated === true }];
          case GUARD_SQL.countApplied:
            return [{ n: applied.n }];
          case GUARD_SQL.claimOf: {
            const env = claims.get(host);
            return env ? [{ vercel_env: env }] : [];
          }
          case GUARD_SQL.claim:
            if (!applied.migrated) throw new Error('relation does not exist');
            if (!claims.has(host)) claims.set(host, params[1] as Target);
            return [];
          default:
            throw new Error(`unexpected sql: ${text}`);
        }
      })();
      return Promise.resolve(rows as T[]);
    },
  };
  return { conn, migrateFn };
}

describe('guardedMigrate (AC6) on a fake conn', () => {
  it('G1: a host is never accepted by both envs, and a claimed host refuses the other env', async () => {
    const step = fc.record({
      target: fc.constantFrom<Target>('production', 'preview'),
      host: fc.constantFrom(sha('a'), sha('b'), sha('c')),
      pending: fc.nat({ max: 2 }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
        const claims = new Map<string, Target>();
        const accepted = new Map<string, Set<Target>>();
        const applied: { n: number; migrated?: boolean } = { n: 0 };
        for (const s of steps) {
          const before = claims.get(s.host);
          const { conn, migrateFn } = fakeConn(claims, applied, { n: s.pending });
          const r = await guardedMigrate(conn, { target: s.target, hostSha256: s.host });
          if (before && before !== s.target) {
            expect(r).toEqual({ code: 'hostClaimedByOther' });
            expect(migrateFn).not.toHaveBeenCalled();
          }
          if (r.code === 'ok') {
            const set = accepted.get(s.host) ?? new Set<Target>();
            set.add(s.target);
            accepted.set(s.host, set);
          }
        }
        for (const set of accepted.values()) expect(set.size).toBe(1);
      }),
      runs,
    );
  });

  it('returns hostClaimedByOther when a race claims the host during migrate', async () => {
    const claims = new Map<string, Target>();
    const { conn } = fakeConn(claims, { n: 0 }, { n: 1 });
    const inner = conn.migrate;
    conn.migrate = async () => {
      await inner();
      claims.set(sha('a'), 'production');
    };
    expect(await guardedMigrate(conn, { target: 'preview', hostSha256: sha('a') })).toEqual({
      code: 'hostClaimedByOther',
    });
  });

  it('returns codes, never driver text, and releases the lock on error', async () => {
    const calls: string[] = [];
    const conn: MigrateConn = {
      query: <T>(text: string): Promise<T[]> => {
        calls.push(text);
        if (text === GUARD_SQL.guardTableExists) {
          return Promise.reject(new Error('host secret.neon.tech refused'));
        }
        return Promise.resolve([{}] as T[]);
      },
      migrate: () => Promise.resolve(),
    };
    const r = await guardedMigrate(conn, { target: 'preview', hostSha256: sha('a') });
    expect(r).toEqual({ code: 'dbError' });
    expect(calls.at(-1)).toBe(GUARD_SQL.unlock);
  });
});

describe('guardedMigrate (AC6) on PGlite', () => {
  function pgliteConn(pg: PGlite) {
    const calls: string[] = [];
    const migrateFn = vi.fn(() => migrate(drizzle({ client: pg }), { migrationsFolder }));
    const conn: MigrateConn = {
      query: async <T>(text: string, params?: unknown[]) => {
        calls.push(text);
        return (await pg.query<T>(text, params)).rows;
      },
      migrate: migrateFn,
    };
    return { conn, calls, migrateFn };
  }

  const advisoryLocks = async (pg: PGlite) =>
    (
      await pg.query<{ n: number }>(
        `select count(*)::int as n from pg_locks where locktype = 'advisory'`,
      )
    ).rows[0]?.n;

  const tables = async (pg: PGlite) =>
    (
      await pg.query<{ t: string }>(
        `select table_schema || '.' || table_name as t from information_schema.tables
         where table_schema in ('public', 'drizzle') order by 1`,
      )
    ).rows.map((r) => r.t);

  it('claims, re-runs as a no-op and refuses the other env on a fresh database', async () => {
    const pg = new PGlite();
    try {
      const hashA = sha('ep-a.example');
      const first = pgliteConn(pg);
      expect(await guardedMigrate(first.conn, { target: 'preview', hostSha256: hashA })).toEqual({
        code: 'ok',
        applied: MIGRATION_COUNT,
      });
      expect(first.calls[0]).toBe(GUARD_SQL.lock);
      expect(first.calls.at(-1)).toBe(GUARD_SQL.unlock);
      expect(await advisoryLocks(pg)).toBe(0);
      expect((await pg.query(`select host_sha256, vercel_env from deploy_target`)).rows).toEqual([
        { host_sha256: hashA, vercel_env: 'preview' },
      ]);

      const again = pgliteConn(pg);
      expect(await guardedMigrate(again.conn, { target: 'preview', hostSha256: hashA })).toEqual({
        code: 'ok',
        applied: 0,
      });

      const schemaBefore = await tables(pg);
      const prod = pgliteConn(pg);
      expect(await guardedMigrate(prod.conn, { target: 'production', hostSha256: hashA })).toEqual({
        code: 'hostClaimedByOther',
      });
      expect(prod.migrateFn).not.toHaveBeenCalled();
      expect(await tables(pg)).toEqual(schemaBefore);
      expect(await advisoryLocks(pg)).toBe(0);
    } finally {
      await pg.close();
    }
  });

  it('a copy-on-write preview branch seeded with production accepts a preview on its own host', async () => {
    const pg = new PGlite();
    try {
      const hashP = sha('ep-prod.example');
      const hashA = sha('ep-branch.example');
      expect(
        await guardedMigrate(pgliteConn(pg).conn, { target: 'production', hostSha256: hashP }),
      ).toEqual({ code: 'ok', applied: MIGRATION_COUNT });
      expect(
        await guardedMigrate(pgliteConn(pg).conn, { target: 'preview', hostSha256: hashA }),
      ).toEqual({ code: 'ok', applied: 0 });
      const rows = await pg.query(
        `select host_sha256, vercel_env from deploy_target order by vercel_env`,
      );
      expect(rows.rows).toEqual([
        { host_sha256: hashA, vercel_env: 'preview' },
        { host_sha256: hashP, vercel_env: 'production' },
      ]);

      // CHECK constraints (AC4).
      for (const [h, env] of [
        [sha('x'), 'development'],
        ['NOT-HEX', 'preview'],
        [sha('y').toUpperCase(), 'preview'],
      ]) {
        await expect(
          pg.query(`insert into deploy_target (host_sha256, vercel_env) values ($1, $2)`, [h, env]),
        ).rejects.toMatchObject({ code: '23514' });
      }
    } finally {
      await pg.close();
    }
  });

  it('holds the lock during migrate and releases it when migrate throws', async () => {
    const pg = new PGlite();
    try {
      const { conn } = pgliteConn(pg);
      let held: number | undefined;
      conn.migrate = async () => {
        held = await advisoryLocks(pg);
        throw new Error('boom at host secret');
      };
      expect(await guardedMigrate(conn, { target: 'preview', hostSha256: sha('z') })).toEqual({
        code: 'migrateFailed',
      });
      expect(held).toBe(1);
      expect(await advisoryLocks(pg)).toBe(0);
    } finally {
      await pg.close();
    }
  });
});
