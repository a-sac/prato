/**
 * `doc-store` (029b, 028b): no row reads as the loader's defaults, but a present row whose doc is
 * nullish is invalid and fails closed (never read as the defaults, never overwritten).
 */
import { describe, expect, it } from 'vitest';
import { casWrite, type DocRow, type Loaded, readDoc } from './doc-store.ts';

class Invalid extends Error {}
const invalid = () => new Invalid();
/** Like the real loaders: `null` is the defaults. */
const load = (raw: unknown): Loaded<{ n: number }, string> =>
  raw === null || raw === undefined
    ? { ok: true, value: { n: 0 } }
    : typeof raw === 'object' && 'n' in raw && typeof raw.n === 'number'
      ? { ok: true, value: { n: raw.n } }
      : { ok: false, issues: ['bad'] };
const bump = (d: { n: number }): Loaded<{ n: number }, string> => ({
  ok: true,
  value: { n: d.n + 1 },
});

function row(stored: { doc: unknown; rev: number } | null) {
  const writes: unknown[] = [];
  const r: DocRow = {
    read: () => Promise.resolve(stored),
    insert: (doc) => {
      writes.push(doc);
      return Promise.resolve(true);
    },
    update: (doc) => {
      writes.push(doc);
      return Promise.resolve(true);
    },
  };
  return { r, writes };
}

describe('doc-store nullish docs (N1)', () => {
  it('no row: the defaults at rev 0, and a write inserts', async () => {
    expect(await readDoc(row(null).r, load, invalid)).toEqual({ value: { n: 0 }, rev: 0 });
    const { r, writes } = row(null);
    expect(await casWrite(r, load, bump, invalid)).toEqual({ ok: true, value: { n: 1 }, rev: 1 });
    expect(writes).toEqual([{ n: 1 }]);
  });

  it.each([null, undefined])(
    'a present row with doc %s is invalid: read and write throw, nothing is written',
    async (doc) => {
      await expect(readDoc(row({ doc, rev: 3 }).r, load, invalid)).rejects.toBeInstanceOf(Invalid);
      const { r, writes } = row({ doc, rev: 3 });
      await expect(casWrite(r, load, bump, invalid)).rejects.toBeInstanceOf(Invalid);
      expect(writes).toEqual([]);
    },
  );
});
