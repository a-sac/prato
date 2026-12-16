import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPdf, receiptRows } from '../e2e/receipt-files.ts';
import { checkDirectory, countLines, formatReport, main, summarise } from './receipts-check.ts';

const TODAY = '2026-12-16';
const SECRET = 'ZZSEGREDO';

describe('receipts:check (062f)', () => {
  it('counts items, total match, flags and unparsed lines', () => {
    const c = countLines(
      [
        { text: `${SECRET} A 1,50 A` },
        { text: 'OUTRO 2,50 A' },
        { text: 'TOTAL 4,00' },
        { text: 'MULTIBANCO 4,00' },
      ],
      TODAY,
      'pdf',
    );
    expect(c).toMatchObject({ kind: 'pdf', items: 2, hasTotal: true, sumMatches: true });
  });

  it('summarises and prints numbers and fixed labels only', () => {
    const s = summarise([
      { kind: 'pdf', items: 3, hasTotal: true, sumMatches: true, flagged: 1, unparsed: 2 },
      { kind: 'image', items: 1, hasTotal: false, sumMatches: false, flagged: 0, unparsed: 0 },
      { kind: 'scanned', items: 0, hasTotal: false, sumMatches: false, flagged: 0, unparsed: 0 },
    ]);
    expect(s).toMatchObject({ files: 3, items: 4, withTotal: 1, sumMatches: 1, flagged: 1 });
    expect(formatReport(s)).toBe(
      [
        'files: 3 (pdf 1, photo 1, scanned pdf skipped 1, unreadable 0)',
        'items: 4',
        'sumMatches: 1/1 (100%) of files with a total',
        'flagged items: 1',
        'unparsed lines: 2',
      ].join('\n'),
    );
  });

  it('reads a real PDF in Node and never prints its text, names or paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), `prato-${SECRET}-`));
    try {
      await writeFile(
        join(dir, `${SECRET}.pdf`),
        buildPdf(
          receiptRows(
            [
              { name: `${SECRET} UM`, price: '1,89' },
              { name: `${SECRET} DOIS`, price: '0,89' },
            ],
            '01-12-2026',
          ),
        ),
      );
      await writeFile(join(dir, 'broken.pdf'), 'not a pdf');
      await writeFile(join(dir, 'notes.txt'), 'ignored');
      const summary = await checkDirectory(dir, TODAY);
      expect(summary).toMatchObject({ files: 2, pdf: 1, failed: 1, items: 2, sumMatches: 1 });
      const out = formatReport(summary);
      for (const leak of [SECRET, '1,89', 'LOJA', 'NIF', dir, 'broken', 'pdf.pdf'])
        expect(out).not.toContain(leak);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('main prints a usage error without a directory and nothing but the report otherwise', async () => {
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await main(
        [],
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(
      await main(
        [`/nonexistent-${SECRET}`],
        (l) => out.push(l),
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(out).toEqual([]);
    expect(err.join('\n')).not.toContain(SECRET);
  });

  it('main never prints the directory or an error when a file cannot be read', async () => {
    const dir = await mkdtemp(join(tmpdir(), `prato-${SECRET}-`));
    try {
      // A directory named like a PDF: listed, then readFile throws.
      await mkdir(join(dir, `${SECRET}.pdf`));
      const out: string[] = [];
      const err: string[] = [];
      expect(
        await main(
          [dir],
          (l) => out.push(l),
          (l) => err.push(l),
        ),
      ).toBe(0);
      const all = [...out, ...err].join('\n');
      expect(out.join('\n')).toContain('unreadable 1');
      for (const leak of [SECRET, dir, 'EISDIR']) expect(all).not.toContain(leak);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
