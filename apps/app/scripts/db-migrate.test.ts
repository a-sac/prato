import { describe, expect, it, vi } from 'vitest';
import type { GuardResult } from '../server/db/migrate-guard.ts';
import { main, type MigrateDeps, type MigrateSession } from './db-migrate.ts';

const runEnv = {
  VERCEL: '1',
  VERCEL_ENV: 'preview',
  VERCEL_GIT_COMMIT_REF: 'develop',
  DATABASE_URL_UNPOOLED: 'postgresql://user:pw@ep-a.example.test/app',
};

function deps(session?: Partial<MigrateSession>, connectError?: Error) {
  const lines: string[] = [];
  const end = vi.fn(() => Promise.resolve());
  const connect = vi.fn((url: string): Promise<MigrateSession> => {
    if (connectError) return Promise.reject(connectError);
    expect(new URL(url).searchParams.get('sslmode')).toBe('verify-full');
    return Promise.resolve({
      query: <T>() => Promise.resolve([] as T[]),
      migrate: () => Promise.resolve(),
      end,
      ...session,
    });
  });
  const d: MigrateDeps = { connect, log: (l) => lines.push(l) };
  return { d, lines, connect, end };
}

describe('db-migrate main (AC7)', () => {
  it('skips with exit 0 and never connects outside Vercel', async () => {
    const lines: string[] = [];
    const connect = vi.fn(() => {
      throw new Error('must not connect');
    });
    expect(await main({}, { connect, log: (l) => lines.push(l) })).toBe(0);
    expect(lines).toEqual(['db:migrate skip']);
    expect(connect).not.toHaveBeenCalled();
  });

  it('fails with exit 1 and the code only', async () => {
    const { d, lines, connect } = deps();
    expect(await main({ ...runEnv, VERCEL_GIT_COMMIT_REF: 'main' }, d)).toBe(1);
    expect(lines).toEqual(['db:migrate fail refMismatch']);
    expect(connect).not.toHaveBeenCalled();
  });

  it('runs the guard and reports the target and applied count', async () => {
    const session: Partial<MigrateSession> = {
      query: <T>(text: string) =>
        Promise.resolve((text.includes('vercel_env') ? [{ vercel_env: 'preview' }] : [{}]) as T[]),
    };
    const { d, lines, connect, end } = deps(session);
    expect(await main(runEnv, d)).toBe(0);
    expect(lines).toEqual(['db:migrate ok preview applied=0']);
    expect(connect).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledOnce();
  });

  it.each<[string, Partial<MigrateSession>, GuardResult['code']]>([
    [
      'host claimed by the other env',
      {
        query: <T>(text: string) =>
          Promise.resolve(
            (text.includes('to_regclass')
              ? [{ present: true }]
              : text.includes('vercel_env')
                ? [{ vercel_env: 'production' }]
                : [{}]) as T[],
          ),
      },
      'hostClaimedByOther',
    ],
    ['migrate throws', { migrate: () => Promise.reject(new Error('secret')) }, 'migrateFailed'],
  ])('%s → exit 1, prints the code and always ends the client', async (_n, session, code) => {
    const { d, lines, end } = deps(session);
    expect(await main(runEnv, d)).toBe(1);
    expect(lines).toEqual([`db:migrate fail ${code}`]);
    expect(end).toHaveBeenCalledOnce();
  });

  it('a connection failure prints a code, not the driver error', async () => {
    const { d, lines } = deps(undefined, new Error('getaddrinfo ep-a.example.test pw'));
    expect(await main(runEnv, d)).toBe(1);
    expect(lines).toEqual(['db:migrate fail connectFailed']);
  });
});
