import { afterEach, describe, expect, it, vi } from 'vitest';
import { LATEST_MIGRATION_WHEN, probeDb } from './health.ts';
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
