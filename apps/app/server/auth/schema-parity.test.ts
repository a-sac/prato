import { getAuthTables } from 'better-auth/db';
import { getTableColumns, getTableName, is, Table } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as authSchema from '../db/auth-schema.ts';
import { authOptions } from './auth.ts';
import { TEST_AUTH_CONFIG } from './test/harness.ts';

// Catches a Better Auth upgrade that needs `pnpm --filter @prato/app auth:schema` re-run.
const options = authOptions(null as never, TEST_AUTH_CONFIG, () => Promise.resolve(null));
const expected = Object.values(getAuthTables(options));
const tables = new Map<string, Table>();
for (const [key, value] of Object.entries(authSchema) as [string, unknown][]) {
  if (is(value, Table)) tables.set(key, value);
}

describe('auth-schema.ts parity with Better Auth', () => {
  it('has exactly the tables Better Auth expects, under their model names', () => {
    expect(expected.map((t) => t.modelName).sort()).toEqual([...tables.keys()].sort());
    for (const [key, table] of tables) expect(getTableName(table)).toBe(key);
  });

  it.each(expected.map((t) => [t.modelName, t] as const))(
    '%s has a column for every Better Auth field',
    (modelName, t) => {
      const table = tables.get(modelName);
      expect(table).toBeDefined();
      const columns = Object.keys(table ? getTableColumns(table) : {});
      const fields = Object.entries(t.fields).map(([key, f]) => f.fieldName ?? key);
      expect(columns).toEqual(expect.arrayContaining(['id', ...fields]));
    },
  );
});
