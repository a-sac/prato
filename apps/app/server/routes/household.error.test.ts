import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { ScopeViolation, scopedDb } from '../db/scoped.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, seedLinkedHouseholds, type Household } from '../http/test/api.ts';
import { USER_A, USER_B } from '../auth/test/harness.ts';

vi.mock('../db/scoped.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../db/scoped.ts')>();
  const scopedDb = vi.fn(real.scopedDb);
  // `scopeResolver` calls `scopedDb` inside its module, so route it through the mock.
  const scopeResolver: typeof real.scopeResolver = (db) => async (userId) => {
    const scope = await real.resolveScope(db, userId);
    return scope ? scopedDb(db, scope) : null;
  };
  return { ...real, scopedDb, scopeResolver };
});

let t: TestDb;
let hh: Household;

beforeEach(async () => {
  t = await createTestDb();
  hh = await seedLinkedHouseholds(t.db);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

function spyLogs(): MockInstance[] {
  return (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => undefined),
  );
}

describe('AC10 errors on scoped routes', () => {
  it.each([
    [
      'a Drizzle-style query error',
      () =>
        new Error(
          `Failed query: select "display_name" from "person" where "household_id" = $1\nparams: ${hh.ids.h1}, Pessoa B, ${USER_B.email}`,
          { cause: { code: '57P01', detail: `Key (user_id)=(${hh.users.b})` } },
        ),
      'internal:Error:57P01',
    ],
    [
      'a ScopeViolation',
      () => new ScopeViolation('scope_key', 'nutrition_profile'),
      'internal:ScopeViolation',
    ],
  ])('%s answers 500 internal and logs only name and SQLSTATE', async (_label, make, line) => {
    vi.mocked(scopedDb).mockImplementationOnce((_db, scope) => ({
      scope,
      own: null as never,
      shared: null as never,
      household: () => Promise.reject(make()),
      members: () => Promise.reject(make()),
      invites: {
        create: () => Promise.reject(make()),
        revoke: () => Promise.reject(make()),
        current: () => Promise.reject(make()),
      },
      transaction: () => Promise.reject(make()),
    }));
    const spies = spyLogs();
    const res = await api(hh.h.app, 'GET', '/api/household', { cookie: hh.cookies.a });
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'internal' });
    const calls = spies.map((s) => s.mock.calls);
    expect(calls).toEqual([[], [], [], [[line]], []]);
    const logged = JSON.stringify(calls);
    for (const value of [
      hh.ids.h1,
      hh.users.b,
      'Pessoa B',
      'Casa 1',
      USER_A.email,
      USER_B.email,
      'nutrition_profile',
      'scope_key',
    ]) {
      expect(logged).not.toContain(value);
    }
  });

  it('a real constraint error from the DB logs only its SQLSTATE', async () => {
    vi.mocked(scopedDb).mockImplementationOnce((db, scope) => {
      return {
        scope,
        own: null as never,
        shared: null as never,
        household: async () => {
          // A real Postgres error (22P02) whose message carries a row value.
          await db.execute(`select 'Pessoa B'::int`);
          return { id: '', name: null };
        },
        members: () => Promise.resolve([]),
        invites: {
          create: () => Promise.reject(new Error('unused')),
          revoke: () => Promise.reject(new Error('unused')),
          current: () => Promise.resolve(null),
        },
        transaction: () => Promise.reject(new Error('unused')),
      };
    });
    const spies = spyLogs();
    const res = await api(hh.h.app, 'GET', '/api/household', { cookie: hh.cookies.a });
    expect(res.status).toBe(500);
    const logged = JSON.stringify(spies.map((s) => s.mock.calls));
    expect(logged).toMatch(/^\[\[\],\[\],\[\],\[\["internal:[A-Za-z]+:[0-9A-Z]{5}"\]\],\[\]\]$/);
    expect(logged).not.toContain('Pessoa');
  });
});
