import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TABLE_SCOPE } from '../server/db/scope.ts';
import {
  checkRestore,
  committedJournal,
  type ExpectedEntry,
  format,
  parseUrlArg,
  runRestoreCheck,
} from './restore-check.ts';

const required = Object.keys(TABLE_SCOPE);

const exp = (n: number): ExpectedEntry[] =>
  Array.from({ length: n }, (_, i) => ({
    when: i + 1,
    tag: `000${String(i)}_m`,
    hash: `h${String(i)}`,
  }));
const asApplied = (e: readonly ExpectedEntry[]) => e.map(({ when, hash }) => ({ when, hash }));

describe('checkRestore', () => {
  it('passes when the journal and every table match, whatever the row order', () => {
    const expected = exp(3);
    expect(
      checkRestore({
        applied: asApplied(expected).reverse(),
        expected,
        present: required,
        required,
      }),
    ).toEqual([]);
  });

  it('reports a missing migrations table and each missing table', () => {
    expect(
      checkRestore({
        applied: null,
        expected: exp(1),
        present: required.filter((t) => t !== 'person'),
        required,
      }),
    ).toEqual([{ code: 'journalMissing' }, { code: 'tableMissing', table: 'person' }]);
  });

  it('names the first entry that is missing from the restore', () => {
    const expected = exp(3);
    expect(
      checkRestore({
        applied: asApplied(expected).slice(0, 2),
        expected,
        present: required,
        required,
      }),
    ).toEqual([
      {
        code: 'journalMismatch',
        applied: 2,
        expected: 3,
        index: 2,
        entry: '0002_m',
        kind: 'missing',
      },
    ]);
  });

  it('flags an extra applied entry', () => {
    const expected = exp(2);
    const applied = [...asApplied(expected), { when: 99, hash: 'zz' }];
    expect(checkRestore({ applied, expected, present: required, required })).toEqual([
      { code: 'journalMismatch', applied: 3, expected: 2, index: 2, entry: '#2', kind: 'extra' },
    ]);
  });

  it('flags same-count different content (timestamp or hash)', () => {
    const expected = exp(3);
    const byWhen = asApplied(expected).map((e, i) => (i === 1 ? { ...e, when: 50 } : e));
    const byHash = asApplied(expected).map((e, i) => (i === 2 ? { ...e, hash: 'other' } : e));
    expect(checkRestore({ applied: byWhen, expected, present: required, required })).toEqual([
      {
        code: 'journalMismatch',
        applied: 3,
        expected: 3,
        index: 1,
        entry: '0001_m',
        kind: 'differs',
      },
    ]);
    expect(checkRestore({ applied: byHash, expected, present: required, required })).toEqual([
      {
        code: 'journalMismatch',
        applied: 3,
        expected: 3,
        index: 2,
        entry: '0002_m',
        kind: 'differs',
      },
    ]);
  });

  it('is clean exactly when applied equals expected and no table is missing', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 8 }), fc.subarray(required), (n, present) => {
        const expected = exp(n);
        const issues = checkRestore({ applied: asApplied(expected), expected, present, required });
        expect(issues.filter((i) => i.code === 'tableMissing')).toHaveLength(
          required.length - present.length,
        );
        expect(issues.some((i) => i.code.startsWith('journal'))).toBe(false);
      }),
      { seed: 20261215, numRuns: 100 },
    );
  });
});

describe('runRestoreCheck', () => {
  const journal = committedJournal();
  const rows = (e: readonly ExpectedEntry[]) =>
    e.map((x) => ({ created_at: String(x.when), hash: x.hash }));

  const fake = (present: boolean, applied: ReturnType<typeof rows>, tables: string[]) => ({
    expected: journal,
    query: <T>(text: string): Promise<T[]> => {
      if (text.includes('to_regclass')) return Promise.resolve([{ present }] as T[]);
      if (text.includes('__drizzle_migrations')) return Promise.resolve(applied as T[]);
      return Promise.resolve(tables.map((table_name) => ({ table_name })) as T[]);
    },
  });

  it('accepts a faithful restore of the committed journal', async () => {
    expect(await runRestoreCheck(fake(true, rows(journal), required))).toEqual([]);
  });

  it('flags a restore that is one migration behind, naming it', async () => {
    const issues = await runRestoreCheck(fake(true, rows(journal.slice(0, -1)), required));
    const last = journal[journal.length - 1];
    expect(format(issues)).toEqual([
      `journalMismatch\tmissing at #${String(journal.length - 1)} ${last?.tag ?? ''} (applied=${String(journal.length - 1)} expected=${String(journal.length)})`,
    ]);
  });

  it('flags changed content with the same count', async () => {
    const changed = rows(journal).map((r, i) => (i === 0 ? { ...r, hash: 'x' } : r));
    const issues = await runRestoreCheck(fake(true, changed, required));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: 'journalMismatch', index: 0, kind: 'differs' });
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
