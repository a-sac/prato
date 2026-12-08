import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NUTRIENT_KEYS, type CatalogEntry, type ImportedSourceTable } from '@prato/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Cell } from './cells.ts';
import { main, type BuildDeps, type Io } from './cli.ts';
import { SOURCES, type SourceConfig } from './sources.ts';
import { xlsxFromGrid } from './zip-fixture.ts';

const REAL = SOURCES['insa-tca'];
const header: Cell[] = [
  'Cod',
  'Nome do alimento',
  'Nível 1',
  ...NUTRIENT_KEYS.map((k) => REAL.columns[k]),
];
const values = [100, 2, 20, 1, 3, 1, 0.5, 0.1, 40, 70, 0];
const grid = [
  ['title', null],
  header,
  ['A001', 'Alimento sintético', 'Cereais', ...values],
  ['A002', 'Outro sintético', 'Cereais', ...values],
];
const xlsx = xlsxFromGrid(REAL.sheet, grid);
const sha = createHash('sha256').update(xlsx).digest('hex');
const config: SourceConfig = { ...REAL, sha256: sha };

const entry = (i: number, refs: CatalogEntry['refs']): CatalogEntry => ({
  id: `item-${String(i)}`,
  name: `Item ${String.fromCharCode(97 + i)}`,
  aliases: [],
  category: 'other',
  basis: 'g',
  refs,
});
const ciqualRow = {
  code: 'C1',
  name: 'Sintético',
  nutrients: Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, 1])),
};
const ciqual = {
  source: 'ciqual',
  version: 'v',
  licence: 'l',
  attribution: 'a',
  rows: [ciqualRow],
} as unknown as ImportedSourceTable;

let root: string;
let out: string[];
let err: string[];
const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l) };
const writeCatalog = (c: CatalogEntry[]): void => {
  mkdirSync(join(root, 'content/foods/sources'), { recursive: true });
  writeFileSync(join(root, 'content/foods/catalog.json'), JSON.stringify(c));
  writeFileSync(join(root, SOURCES.ciqual.out), JSON.stringify(ciqual));
};
const okCatalog = (): CatalogEntry[] => [
  entry(0, { 'insa-tca': 'A001', ciqual: 'C1' }),
  entry(1, { 'insa-tca': 'A002' }),
  entry(2, { ciqual: 'C1' }),
];
const response = (status: number, body: Uint8Array = new Uint8Array()): Response =>
  new Response(status === 200 ? Buffer.from(body) : null, { status });
const next = (q: Response[]): Response => {
  const r = q.shift();
  if (!r) throw new Error('empty');
  return r;
};
const sleeps: number[] = [];
const deps = (fetchImpl: typeof fetch, env: Record<string, string>): BuildDeps => ({
  fetchImpl,
  config,
  env,
  sleep: (ms) => {
    sleeps.push(ms);
    return Promise.resolve();
  },
});
const vercel = { VERCEL: '1', VERCEL_ENV: 'preview' };
const outFile = (): string => join(root, config.out);
const rawFile = (): string => join(root, '.cache/foods/raw/insa-tca.xlsx');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'foods-build-'));
  out = [];
  err = [];
  sleeps.length = 0;
  writeCatalog(okCatalog());
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('foods build', () => {
  it('retries a 503 and succeeds on 200', async () => {
    const seq = [response(503), response(200, xlsx)];
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => Promise.resolve(next(seq)), vercel),
    );
    expect(code).toBe(0);
    expect(out).toEqual(['foods:build ok insa-tca rows=2']);
    expect(sleeps).toEqual([2000]);
    expect(existsSync(outFile())).toBe(true);
  });
  it('gives up after 3 attempts with backoff 2 s then 4 s', async () => {
    let n = 0;
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => {
        n += 1;
        return Promise.resolve(response(429));
      }, vercel),
    );
    expect(code).toBe(1);
    expect(n).toBe(3);
    expect(sleeps).toEqual([2000, 4000]);
    expect(err[0]).toBe('foods:build fail fetchFailed');
  });
  it('retries network errors', async () => {
    let n = 0;
    const f: typeof fetch = () => {
      n += 1;
      return n < 3 ? Promise.reject(new Error('net')) : Promise.resolve(response(200, xlsx));
    };
    expect(await main(['build'], root, io, deps(f, vercel))).toBe(0);
  });
  it('does not retry a 404', async () => {
    let n = 0;
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => {
        n += 1;
        return Promise.resolve(response(404));
      }, vercel),
    );
    expect([code, n, sleeps]).toEqual([1, 1, []]);
    expect(err[0]).toBe('foods:build fail fetchFailed');
  });
  it('fails on a sha256 mismatch without retry and writes nothing', async () => {
    let n = 0;
    const bad = new Uint8Array([1, 2, 3]);
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => {
        n += 1;
        return Promise.resolve(response(200, bad));
      }, vercel),
    );
    expect([code, n]).toEqual([1, 1]);
    expect(err[0]).toBe('foods:build fail sha256Mismatch');
    expect(existsSync(rawFile())).toBe(false);
    expect(existsSync(outFile())).toBe(false);
  });
  it('removes a stale output and fails with importFailed, printing issue codes only', async () => {
    mkdirSync(join(root, '.cache/foods'), { recursive: true });
    writeFileSync(outFile(), 'stale');
    writeCatalog([entry(0, { 'insa-tca': 'ZZ99', ciqual: 'C1' })]);
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => Promise.resolve(response(200, xlsx)), vercel),
    );
    expect(code).toBe(1);
    expect(existsSync(outFile())).toBe(false);
    expect(err[0]).toBe('foods:build fail importFailed');
    expect(err.join('\n')).toContain('unknownCode ZZ99');
    expect(out).toEqual([]);
  });
  it('fails the gate when more than 5% of foods are missing, and removes the output', async () => {
    writeCatalog([...okCatalog(), entry(3, { ciqual: 'NOPE' })]);
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => Promise.resolve(response(200, xlsx)), vercel),
    );
    expect(code).toBe(1);
    expect(err[0]).toBe('foods:build fail gate');
    expect(existsSync(outFile())).toBe(false);
  });
  it('fails on an unknown Vercel environment', async () => {
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => Promise.reject(new Error('no')), { VERCEL: '1' }),
    );
    expect([code, err[0]]).toEqual([1, 'foods:build fail envUnknown']);
  });
  it('skips locally without a raw file and never fetches', async () => {
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => Promise.reject(new Error('no')), {}),
    );
    expect([code, out]).toEqual([0, ['foods:build skip insa-tca']]);
    expect(existsSync(outFile())).toBe(false);
  });
  it('imports locally from a pinned raw file', async () => {
    mkdirSync(join(root, '.cache/foods/raw'), { recursive: true });
    writeFileSync(rawFile(), xlsx);
    const code = await main(
      ['build'],
      root,
      io,
      deps(() => Promise.reject(new Error('no')), {}),
    );
    expect([code, out]).toEqual([0, ['foods:build ok insa-tca rows=2']]);
    expect(readFileSync(outFile(), 'utf8')).toContain('A001');
  });
  it('skips locally when the raw file does not match the pin', async () => {
    mkdirSync(join(root, '.cache/foods/raw'), { recursive: true });
    writeFileSync(rawFile(), new Uint8Array([9]));
    await main(
      ['build'],
      root,
      io,
      deps(() => Promise.reject(new Error('no')), {}),
    );
    expect(out).toEqual(['foods:build skip insa-tca']);
  });
});
