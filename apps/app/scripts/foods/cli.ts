import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { normaliseName, validateCatalog, type CatalogEntry } from '@prato/domain';
import { adaptGrid, findColumn } from './adapt.ts';
import { SOURCES, isImportSource, type ImportSource } from './sources.ts';
import { serialiseTable } from './serialise.ts';
import { readGrid } from './xlsx.ts';

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE = 'usage: foods fetch <source> | import <source> [--review] | find <source> <text>';
const rawPath = (root: string, s: ImportSource): string =>
  join(root, '.cache', 'foods', 'raw', `${s}.xlsx`);
const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

function writeAtomic(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function loadCatalog(root: string): CatalogEntry[] | null {
  const catalog = JSON.parse(
    readFileSync(join(root, 'content', 'foods', 'catalog.json'), 'utf8'),
  ) as CatalogEntry[];
  return validateCatalog(catalog).ok ? catalog : null;
}

async function fetchRaw(source: ImportSource, root: string, io: Io): Promise<number> {
  const cfg = SOURCES[source];
  const res = await fetch(cfg.url, { redirect: 'follow' });
  if (!res.ok) {
    io.err(`fetch failed: HTTP ${String(res.status)}`);
    return 1;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== cfg.sha256) {
    io.err(`sha256 mismatch: expected ${cfg.sha256}, got ${got}. Nothing written.`);
    return 1;
  }
  writeAtomic(rawPath(root, source), bytes);
  io.out(`fetched ${source}: ${String(bytes.length)} bytes, sha256 ok`);
  return 0;
}

async function importSource(
  source: ImportSource,
  root: string,
  review: boolean,
  io: Io,
): Promise<number> {
  const cfg = SOURCES[source];
  const raw = readFileSync(rawPath(root, source));
  if (sha256(raw) !== cfg.sha256) {
    io.err('raw file sha256 does not match the pin. Nothing written.');
    return 1;
  }
  const catalog = loadCatalog(root);
  if (!catalog) {
    io.err('catalog.json does not validate.');
    return 1;
  }
  const r = adaptGrid(await readGrid(raw, cfg.sheet), cfg, catalog);
  const counts = new Map<string, number>();
  for (const w of r.warnings) counts.set(w.code, (counts.get(w.code) ?? 0) + 1);
  const warned = [...counts].map(([c, n]) => `${c}=${String(n)}`).join(' ');
  if (!r.ok) {
    for (const i of r.issues ?? []) io.err(`${i.code} ${i.path}`);
    io.err(`import failed: ${String(r.issues?.length ?? 0)} issues. Nothing written.`);
    return 1;
  }
  writeAtomic(join(root, cfg.out), serialiseTable(r.value));
  io.out(`${source}: ${String(r.value.rows.length)} rows written to ${cfg.out}`);
  io.out(`warnings: ${warned === '' ? 'none' : warned}`);
  if (review) {
    const rowByCode = new Map(r.value.rows.map((x) => [x.code, x]));
    for (const e of catalog) {
      const row = rowByCode.get(e.refs[source] ?? '');
      if (!row) continue;
      const n = row.nutrients;
      io.out(
        `${e.id} | ${e.name} | ${row.name} | ${[n.energyKcal, n.proteinG, n.carbsG, n.fatG].map((v) => String(v)).join(' ')}`,
      );
    }
  }
  return 0;
}

async function find(source: ImportSource, text: string, root: string, io: Io): Promise<number> {
  const cfg = SOURCES[source];
  const raw = readFileSync(rawPath(root, source));
  if (sha256(raw) !== cfg.sha256) {
    io.err('raw file sha256 does not match the pin. Nothing read.');
    return 1;
  }
  const grid = await readGrid(raw, cfg.sheet);
  const header = grid?.[cfg.headerRow - 1];
  if (!grid || !header) {
    io.err('sheet not found');
    return 1;
  }
  const ci = findColumn(header, cfg.codeHeader);
  const ni = findColumn(header, cfg.nameHeader);
  if (typeof ci !== 'number' || typeof ni !== 'number') {
    io.err('code or name column not found');
    return 1;
  }
  const want = normaliseName(text);
  let shown = 0;
  for (const row of grid.slice(cfg.headerRow)) {
    const name = String(row[ni] ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (shown < 20 && normaliseName(name).includes(want)) {
      io.out(`${String(row[ci] ?? '').trim()} | ${name}`);
      shown += 1;
    }
  }
  return 0;
}

/** No path arguments: everything is under `root` (`.cache/foods/` and `content/foods/`). */
export async function main(argv: readonly string[], root: string, io: Io): Promise<number> {
  const [cmd, source, ...rest] = argv;
  if (source === undefined || !isImportSource(source)) {
    io.err(USAGE);
    return 2;
  }
  if (cmd === 'fetch') return fetchRaw(source, root, io);
  if (cmd === 'import') return importSource(source, root, rest.includes('--review'), io);
  if (cmd === 'find' && rest.length > 0) return find(source, rest.join(' '), root, io);
  io.err(USAGE);
  return 2;
}
