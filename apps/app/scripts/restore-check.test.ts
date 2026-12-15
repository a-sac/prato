import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TABLE_SCOPE } from '../server/db/scope.ts';
import { checkRestore, format, parseUrlArg, runRestoreCheck } from './restore-check.ts';

const required = Object.keys(TABLE_SCOPE);

describe('checkRestore', () => {
  it('passes when the journal and every table match', () => {
    expect(
      checkRestore({ applied: [3, 1, 2], expected: [1, 2, 3], present: required, required }),
    ).toEqual([]);
  });

  it('reports a missing migrations table, a mismatch and each missing table', () => {
    const issues = checkRestore({
      applied: null,
      expected: [1],
      present: required.filter((t) => t !== 'person'),
      required,
    });
    expect(issues).toEqual([{ code: 'journalMissing' }, { code: 'tableMissing', table: 'person' }]);
    expect(checkRestore({ applied: [1], expected: [1, 2], present: required, required })).toEqual([
      { code: 'journalMismatch', applied: 1, expected: 2 },
    ]);
    expect(
      checkRestore({ applied: [1, 9], expected: [1, 2], present: required, required }),
    ).toHaveLength(1);
  });

  it('is clean exactly when applied equals expected as a set and no table is missing', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 1000 }), { maxLength: 8 }),
        fc.subarray(required),
        (when, present) => {
          const issues = checkRestore({ applied: when, expected: when, present, required });
          expect(issues.filter((i) => i.code === 'tableMissing')).toHaveLength(
            required.length - present.length,
          );
          expect(issues.some((i) => i.code.startsWith('journal'))).toBe(false);
        },
      ),
      { seed: 20261215, numRuns: 100 },
    );
  });
});

describe('runRestoreCheck', () => {
  const journal = (
    JSON.parse(
      readFileSync(new URL('../server/db/migrations/meta/_journal.json', import.meta.url), 'utf8'),
    ) as { entries: { when: number }[] }
  ).entries.map((e) => e.when);

  const fake = (present: boolean, applied: number[], tables: string[]) => ({
    expected: journal,
    query: <T>(text: string): Promise<T[]> => {
      if (text.includes('to_regclass')) return Promise.resolve([{ present }] as T[]);
      if (text.includes('__drizzle_migrations')) {
        return Promise.resolve(applied.map((a) => ({ created_at: String(a) })) as T[]);
      }
      return Promise.resolve(tables.map((table_name) => ({ table_name })) as T[]);
    },
  });

  it('accepts a faithful restore of the committed journal', async () => {
    expect(await runRestoreCheck(fake(true, journal, required))).toEqual([]);
  });

  it('flags a restore that is one migration behind', async () => {
    const issues = await runRestoreCheck(fake(true, journal.slice(0, -1), required));
    expect(format(issues)).toEqual([
      `journalMismatch\tapplied=${String(journal.length - 1)} expected=${String(journal.length)}`,
    ]);
  });

  it('flags an empty database', async () => {
    const issues = await runRestoreCheck(fake(false, [], []));
    expect(issues[0]).toEqual({ code: 'journalMissing' });
    expect(issues).toHaveLength(1 + required.length);
  });
});

describe('parseUrlArg', () => {
  it('reads both forms and rejects empty', () => {
    expect(parseUrlArg(['--url', 'postgres://x'])).toBe('postgres://x');
    expect(parseUrlArg(['--url=postgres://y'])).toBe('postgres://y');
    expect(parseUrlArg(['--url'])).toBeNull();
    expect(parseUrlArg([])).toBeNull();
  });
});
