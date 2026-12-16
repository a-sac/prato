import { readdir, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import {
  linesFromTextItems,
  parseReceipt,
  RECEIPT_BOUNDS,
  type ReceiptLine,
  type TextItem,
} from '@prato/domain';
import { LIMITS } from '../src/receipts/types.ts';

/**
 * Owner-run calibration (spec 062f). `pnpm --filter @prato/app receipts:check <dir>` reads the
 * owner's own receipt files with the same PDF line grouping and parser as the app and prints
 * COUNTS ONLY: never a line, a name, a price, a file name or a path. Agents never run it.
 */
export type CheckKind = 'pdf' | 'image' | 'scanned' | 'failed';

export interface FileCount {
  kind: CheckKind;
  items: number;
  /** A total line was read. */
  hasTotal: boolean;
  sumMatches: boolean;
  /** Items with at least one flag. */
  flagged: number;
  unparsed: number;
}

export interface Summary {
  files: number;
  pdf: number;
  image: number;
  scanned: number;
  failed: number;
  items: number;
  withTotal: number;
  sumMatches: number;
  flagged: number;
  unparsed: number;
}

const EMPTY: FileCount = {
  kind: 'failed',
  items: 0,
  hasTotal: false,
  sumMatches: false,
  flagged: 0,
  unparsed: 0,
};

/** Parses already-read lines into counts. Pure. */
export function countLines(
  lines: readonly ReceiptLine[],
  today: string,
  kind: 'pdf' | 'image',
): FileCount {
  const parsed = parseReceipt(lines, today);
  return {
    kind,
    items: parsed.items.length,
    hasTotal: parsed.totalCents !== null,
    sumMatches: parsed.sumMatches,
    flagged: parsed.items.filter((i) => i.flags.length > 0).length,
    unparsed: parsed.unparsed,
  };
}

export function summarise(counts: readonly FileCount[]): Summary {
  const s: Summary = {
    files: counts.length,
    pdf: 0,
    image: 0,
    scanned: 0,
    failed: 0,
    items: 0,
    withTotal: 0,
    sumMatches: 0,
    flagged: 0,
    unparsed: 0,
  };
  for (const c of counts) {
    s[c.kind]++;
    s.items += c.items;
    s.flagged += c.flagged;
    s.unparsed += c.unparsed;
    if (c.hasTotal) {
      s.withTotal++;
      if (c.sumMatches) s.sumMatches++;
    }
  }
  return s;
}

/** The whole output: numbers and fixed labels only. */
export function formatReport(s: Summary): string {
  const rate =
    s.withTotal === 0 ? 'n/a' : `${String(Math.round((100 * s.sumMatches) / s.withTotal))}%`;
  return [
    `files: ${String(s.files)} (pdf ${String(s.pdf)}, photo ${String(s.image)}, scanned pdf skipped ${String(s.scanned)}, unreadable ${String(s.failed)})`,
    `items: ${String(s.items)}`,
    `sumMatches: ${String(s.sumMatches)}/${String(s.withTotal)} (${rate}) of files with a total`,
    `flagged items: ${String(s.flagged)}`,
    `unparsed lines: ${String(s.unparsed)}`,
  ].join('\n');
}

async function pdfLines(data: Uint8Array): Promise<ReceiptLine[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data,
    disableFontFace: true,
    enableXfa: false,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > LIMITS.maxPages) return [];
    const lines: ReceiptLine[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      const items: TextItem[] = [];
      for (const raw of content.items) {
        if (!('str' in raw)) continue;
        const it = raw as { str: string; height: number; transform: number[] };
        items.push({
          str: it.str,
          x: it.transform[4] ?? 0,
          y: -(it.transform[5] ?? 0),
          h: it.height || Math.abs(it.transform[3] ?? 0),
        });
      }
      lines.push(...linesFromTextItems(items).map((text) => ({ text })));
    }
    return lines.slice(0, RECEIPT_BOUNDS.maxLines);
  } finally {
    await task.destroy();
  }
}

type OcrWorker = Awaited<ReturnType<(typeof import('tesseract.js'))['createWorker']>>;

async function imageLines(worker: OcrWorker, data: Uint8Array): Promise<ReceiptLine[]> {
  const { data: out } = await worker.recognize(Buffer.from(data), {}, { blocks: true });
  const lines: ReceiptLine[] = [];
  for (const block of out.blocks ?? [])
    for (const para of block.paragraphs)
      for (const line of para.lines) {
        const text = line.text.replace(/\s+/g, ' ').trim().slice(0, RECEIPT_BOUNDS.maxLineChars);
        if (text) lines.push({ text, conf: Math.round(line.confidence) });
      }
  return lines.slice(0, RECEIPT_BOUNDS.maxLines);
}

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export async function checkDirectory(dir: string, today: string): Promise<Summary> {
  const names = (await readdir(dir)).sort();
  const counts: FileCount[] = [];
  let ocr: OcrWorker | undefined;
  try {
    for (const name of names) {
      const ext = extname(name).toLowerCase();
      const isPdf = ext === '.pdf';
      if (!isPdf && !IMAGE.has(ext)) continue;
      const path = join(dir, name);
      try {
        if ((await stat(path)).size > LIMITS.maxBytes) throw new Error('too large');
        const data = new Uint8Array(await readFile(path));
        if (isPdf) {
          const lines = await pdfLines(data);
          const chars = lines.reduce((n, l) => n + l.text.length, 0);
          counts.push(
            chars < LIMITS.minTextChars
              ? { ...EMPTY, kind: 'scanned' }
              : countLines(lines, today, 'pdf'),
          );
        } else {
          if (!ocr) {
            const { createWorker, OEM } = await import('tesseract.js');
            const por = dirname(
              createRequire(import.meta.url).resolve('@tesseract.js-data/por/package.json'),
            );
            ocr = await createWorker('por', OEM.LSTM_ONLY, {
              langPath: join(por, '4.0.0_best_int'),
              cacheMethod: 'none',
            });
          }
          counts.push(countLines(await imageLines(ocr, data), today, 'image'));
        }
      } catch {
        // Never print the error: it can quote file content or a path.
        counts.push(EMPTY);
      }
    }
  } finally {
    await ocr?.terminate();
  }
  return summarise(counts);
}

/** CLI body; returns the exit code. Prints counts only. */
export async function main(
  argv: string[],
  out: (l: string) => void,
  err: (l: string) => void,
): Promise<number> {
  const dir = argv[0];
  if (!dir) {
    err('Usage: pnpm --filter @prato/app receipts:check <dir>');
    return 1;
  }
  try {
    out(formatReport(await checkDirectory(dir, new Date().toISOString().slice(0, 10))));
    return 0;
  } catch {
    err('Could not read the directory.');
    return 1;
  }
}
