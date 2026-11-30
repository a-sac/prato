import { afterEach, describe, expect, it, vi } from 'vitest';
import { LATEST_MIGRATION_WHEN, probeDb, type ProbePool } from './health.ts';
import { createTestDb } from './test/pglite.ts';
import type { Db } from './types.ts';

const opts = { expectedWhen: LATEST_MIGRATION_WHEN, timeoutMs: 3000 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('probeDb (AC3)', () => {
  it('expects the last journal entry', () => {
    expect(Number.isInteger(LATEST_MIGRATION_WHEN)).toBe(true);
    expect(LATEST_MIGRATION_WHEN).toBeGreaterThan(1_700_000_000_000);
  });

  it('is ok on a fully migrated database', async () => {
    const t = await createTestDb();
    try {
      expect(await probeDb(t.db, opts)).toBe('ok');
    } finally {
      await t.close();
    }
  });

  it('is behind when the bundle expects a newer migration', async () => {
    const t = await createTestDb();
    try {
      expect(await probeDb(t.db, { ...opts, expectedWhen: LATEST_MIGRATION_WHEN + 1 })).toBe(
        'behind',
      );
    } finally {
      await t.close();
    }
  });

  it('is behind when the migrations table is missing', async () => {
    const t = await createTestDb();
    try {
      await t.query('drop table drizzle.__drizzle_migrations');
      expect(await probeDb(t.db, opts)).toBe('behind');
    } finally {
      await t.close();
    }
  });

  it('is down on a closed client and logs one fixed code', async () => {
    const t = await createTestDb();
    await t.close();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await probeDb(t.db, opts)).toBe('down');
    expect(spy.mock.calls).toEqual([['db_probe_down']]);
  });

  it('is down after the timeout when the database never answers', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const hung = { execute: () => new Promise<never>(() => undefined) } as unknown as Db;
    const p = probeDb(hung, opts);
    await vi.advanceTimersByTimeAsync(2999);
    let settled = false;
    void p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toBe('down');
  });
});

describe('probeDb on a pool: timed-out probes destroy their connection', () => {
  function stubPool(query: (text: string) => Promise<{ rows: unknown[] }>) {
    const released: (boolean | undefined)[] = [];
    const queries: string[] = [];
    const pool: ProbePool = {
      connect: () =>
        Promise.resolve({
          query: (text: string) => {
            queries.push(text);
            return query(text);
          },
          release: (d?: boolean) => {
            released.push(d);
          },
        }),
    };
    return { pool, released, queries };
  }
  const unusedDb = {} as unknown as Db;
  const never = () => new Promise<never>(() => undefined);

  it('sets a server-side statement_timeout below the budget and returns a healthy client', async () => {
    const s = stubPool(() => Promise.resolve({ rows: [{ m: String(LATEST_MIGRATION_WHEN) }] }));
    expect(await probeDb(unusedDb, opts, s.pool)).toBe('ok');
    expect(s.queries).toContain('set local statement_timeout = 2500');
    expect(s.released).toEqual([false]);
  });

  it('answers down within budget when the query hangs, logging one fixed code', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const s = stubPool((t) => (t.startsWith('select') ? never() : Promise.resolve({ rows: [] })));
    const p = probeDb(unusedDb, opts, s.pool);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toBe('down');
    expect(spy.mock.calls).toEqual([['db_probe_down']]);
    expect(s.released).toEqual([]);
  });

  it('destroys a client that is checked out only after the budget ran out', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let give: (() => void) | undefined;
    const released: (boolean | undefined)[] = [];
    const queries: string[] = [];
    const pool: ProbePool = {
      connect: () =>
        new Promise((resolve) => {
          give = () => {
            resolve({
              query: (t: string) => {
                queries.push(t);
                return Promise.resolve({ rows: [] });
              },
              release: (d?: boolean) => {
                released.push(d);
              },
            });
          };
        }),
    };
    const p = probeDb(unusedDb, opts, pool);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toBe('down');
    give?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toEqual([true]);
    expect(queries).toEqual([]);
  });

  it('destroys the client when the query settles after the budget', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let finish: (() => void) | undefined;
    const s = stubPool((t) =>
      t.startsWith('select')
        ? new Promise((resolve) => {
            finish = () => {
              resolve({ rows: [] });
            };
          })
        : Promise.resolve({ rows: [] }),
    );
    const p = probeDb(unusedDb, opts, s.pool);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await p).toBe('down');
    finish?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.released).toEqual([true]);
  });

  it('is down without leaking error text, and destroys the client, on a query error', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const s = stubPool((t) =>
      t.startsWith('select')
        ? Promise.reject(new Error('canceling statement due to statement timeout host=secret'))
        : Promise.resolve({ rows: [] }),
    );
    expect(await probeDb(unusedDb, opts, s.pool)).toBe('down');
    expect(s.released).toEqual([true]);
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret');
    expect(spy.mock.calls).toEqual([['db_probe_down']]);
  });
});
