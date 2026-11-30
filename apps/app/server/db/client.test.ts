import { describe, expect, it, vi } from 'vitest';
import { createDbFromEnv } from './client.ts';

// Creating a pool opens no socket (connections are lazy); no query is ever issued here.
describe('createDbFromEnv (AC1)', () => {
  it.each([{}, { DATABASE_URL: '' }, { DATABASE_URL: 'mysql://u:p@h/db' }, { DATABASE_URL: '::' }])(
    'returns null when unconfigured (%j)',
    (env) => {
      expect(createDbFromEnv(env)).toBeNull();
    },
  );

  it('ignores the unpooled URL', () => {
    expect(createDbFromEnv({ DATABASE_URL_UNPOOLED: 'postgresql://u:p@h/db' })).toBeNull();
  });

  it('builds a small, TLS-verified pool that logs a fixed code on errors', async () => {
    const client = createDbFromEnv({
      DATABASE_URL: 'postgresql://u:p@ep-x-pooler.example.test/app?sslmode=disable',
    });
    if (!client) throw new Error('expected a client');
    try {
      expect(client.pool.options.max).toBe(5);
      expect(client.pool.options.connectionTimeoutMillis).toBe(5000);
      const url = new URL(client.pool.options.connectionString ?? '');
      expect(url.searchParams.get('sslmode')).toBe('verify-full');
      expect(client.pool.totalCount).toBe(0);
      expect(typeof client.db.select).toBe('function');

      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      client.pool.emit('error', new Error('secret host detail'));
      expect(spy.mock.calls).toEqual([['db_pool_error']]);
      spy.mockRestore();
    } finally {
      await client.pool.end();
    }
  });
});
