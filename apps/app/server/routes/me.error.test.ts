import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createTestAuthApp, sessionCookie, USER_A } from '../auth/test/harness.ts';
import { readMe } from '../db/me.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, userIdOf } from '../http/test/api.ts';

vi.mock('../db/me.ts', () => ({ readMe: vi.fn() }));

let t: TestDb;

beforeEach(async () => {
  t = await createTestDb();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

describe('app.onError (011a)', () => {
  it('logs only the error code when readMe fails, and answers 500 internal with no-store', async () => {
    const h = createTestAuthApp(t.db);
    const cookie = sessionCookie(await h.signUp(USER_A)) ?? '';
    const userId = await userIdOf(t.db, USER_A.email);
    // A synthetic Drizzle-style query error: the message carries the SQL and bound params.
    vi.mocked(readMe).mockRejectedValue(
      new Error(
        `Failed query: select "id" from "person" where "user_id" = $1\nparams: ${userId}, ${USER_A.email}`,
        {
          cause: { code: '57P01' },
        },
      ),
    );
    const spies: MockInstance[] = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );

    const res = await api(h.app, 'GET', '/api/me', { cookie });

    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'internal' });
    expect(spies.map((s) => s.mock.calls)).toEqual([[], [], [], [['internal:Error:57P01']], []]);
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).not.toContain(userId);
    expect(logged).not.toContain(USER_A.email);
  });
});
