import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  buildFoods,
  normaliseName,
  validateCatalog,
  type CatalogEntry,
  type ImportedSourceTable,
} from '@prato/domain';
import { adaptGrid, findColumn } from './adapt.ts';
import { decideInsaBuild } from './insa-build.ts';
import { SOURCES, isImportSource, type ImportSource, type SourceConfig } from './sources.ts';
import { serialiseTable } from './serialise.ts';
import { readGrid } from './xlsx.ts';

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE =
  'usage: foods fetch <source> | import <source> [--review] | find <source> <text> | build';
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

type ImportOutcome =
  { ok: true; table: ImportedSourceTable; catalog: CatalogEntry[]; warned: string } | { ok: false };

/** Validates the raw file against the pin and adapts it. Writes `cfg.out` only on success. */
async function importCore(cfg: SourceConfig, root: string, io: Io): Promise<ImportOutcome> {
  const raw = readFileSync(rawPath(root, cfg.source as ImportSource));
  if (sha256(raw) !== cfg.sha256) {
    io.err('raw file sha256 does not match the pin. Nothing written.');
    return { ok: false };
  }
  const catalog = loadCatalog(root);
  if (!catalog) {
    io.err('catalog.json does not validate.');
    return { ok: false };
  }
  const r = adaptGrid(await readGrid(raw, cfg.sheet), cfg, catalog);
  const counts = new Map<string, number>();
  for (const w of r.warnings) counts.set(w.code, (counts.get(w.code) ?? 0) + 1);
  const warned = [...counts].map(([c, n]) => `${c}=${String(n)}`).join(' ');
  if (!r.ok) {
    for (const i of r.issues ?? []) io.err(`${i.code} ${i.path}`);
    io.err(`import failed: ${String(r.issues?.length ?? 0)} issues. Nothing written.`);
    return { ok: false };
  }
  writeAtomic(join(root, cfg.out), serialiseTable(r.value));
  return { ok: true, table: r.value, catalog, warned };
}

async function importSource(
  source: ImportSource,
  root: string,
  review: boolean,
  io: Io,
): Promise<number> {
  const cfg = SOURCES[source];
  const r = await importCore(cfg, root, io);
  if (!r.ok) return 1;
  io.out(`${source}: ${String(r.table.rows.length)} rows written to ${cfg.out}`);
  io.out(`warnings: ${r.warned === '' ? 'none' : r.warned}`);
  if (review) {
    const rowByCode = new Map(r.table.rows.map((x) => [x.code, x]));
    for (const e of r.catalog) {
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

export interface BuildDeps {
  readonly fetchImpl?: typeof fetch;
  readonly config?: SourceConfig;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

const ATTEMPTS = 3;
const TIMEOUT_MS = 60_000;
const BACKOFF_MS = [2000, 4000] as const;
const MAX_MISSING = 0.05;

type Download =
  { ok: true; bytes: Uint8Array } | { ok: false; code: 'fetchFailed' | 'sha256Mismatch' };

/** Retries network errors, 5xx and 429. A 4xx or a sha256 mismatch fails at once. */
async function download(cfg: SourceConfig, deps: Required<BuildDeps>): Promise<Download> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    try {
      const res = await deps.fetchImpl(cfg.url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        return sha256(bytes) === cfg.sha256
          ? { ok: true, bytes }
          : { ok: false, code: 'sha256Mismatch' };
      }
      if (res.status < 500 && res.status !== 429) return { ok: false, code: 'fetchFailed' };
    } catch {
      // network error or timeout: retry
    }
    const wait = BACKOFF_MS[attempt];
    if (wait !== undefined) await deps.sleep(wait);
  }
  return { ok: false, code: 'fetchFailed' };
}

/** Output carries codes and counts only: never nutrient values or source names. */
async function buildCmd(root: string, io: Io, given: BuildDeps): Promise<number> {
  const deps: Required<BuildDeps> = {
    fetchImpl: given.fetchImpl ?? fetch,
    config: given.config ?? SOURCES['insa-tca'],
    sleep: given.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    env: given.env ?? process.env,
  };
  const cfg = deps.config;
  const outPath = join(root, cfg.out);
  const details: string[] = [];
  const quiet: Io = { out: () => undefined, err: (l) => details.push(l) };
  const fail = (code: string): number => {
    rmSync(outPath, { force: true });
    io.err(`foods:build fail ${code}`);
    for (const l of details) io.err(l);
    return 1;
  };
  rmSync(outPath, { force: true });
  const decision = decideInsaBuild(deps.env);
  if (decision.kind === 'fail') return fail(decision.code);
  const raw = rawPath(root, 'insa-tca');
  if (decision.kind === 'fetch') {
    const d = await download(cfg, deps);
    if (!d.ok) return fail(d.code);
    writeAtomic(raw, d.bytes);
  } else if (!existsSync(raw) || sha256(readFileSync(raw)) !== cfg.sha256) {
    io.out('foods:build skip insa-tca');
    return 0;
  }
  const imported = await importCore(cfg, root, quiet);
  if (!imported.ok) return fail('importFailed');
  const ciqual = JSON.parse(
    readFileSync(join(root, SOURCES.ciqual.out), 'utf8'),
  ) as ImportedSourceTable;
  const built = buildFoods(imported.catalog, [imported.table, ciqual]);
  if (built.invalid.length > 0 || built.missing.length > MAX_MISSING * imported.catalog.length) {
    return fail('gate');
  }
  io.out(`foods:build ok insa-tca rows=${String(imported.table.rows.length)}`);
  return 0;
}

/** No path arguments: everything is under `root` (`.cache/foods/` and `content/foods/`). */
export async function main(
  argv: readonly string[],
  root: string,
  io: Io,
  deps: BuildDeps = {},
): Promise<number> {
  const [cmd, source, ...rest] = argv;
  if (cmd === 'build' && source === undefined) return buildCmd(root, io, deps);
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
