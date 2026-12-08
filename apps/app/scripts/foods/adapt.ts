import {
  NUTRIENT_KEYS,
  isPlainText,
  per100g,
  validateSourceTable,
  type CatalogEntry,
  type CensoredValue,
  type FoodErrorCode,
  type FoodWarningCode,
  type ImportedRow,
  type ImportedSourceTable,
  type Issue,
  type NutrientKey,
  type Nutrients,
  type Result,
  type SourceTableErrorCode,
} from '@prato/domain';
import { cleanSourceName, normaliseHeader, parseCell, type Cell, type Grid } from './cells.ts';
import type { SourceConfig } from './sources.ts';

export type ImportIssueCode =
  | 'missingSheet'
  | 'missingColumn'
  | 'duplicateColumn'
  | 'unknownCode'
  | 'duplicateCode'
  | 'badCell'
  | 'badName'
  | 'needsDensity'
  | 'densityConflict'
  | SourceTableErrorCode
  | FoodErrorCode;

export type AdaptResult = Result<ImportedSourceTable, 'invalid', ImportIssueCode> & {
  readonly warnings: readonly Issue<FoodWarningCode>[];
};

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const text = (c: Cell | undefined): string =>
  typeof c === 'string' ? c : typeof c === 'number' ? String(c) : '';

/** Index of the single column whose normalised header equals `header`. */
export function findColumn(
  headerCells: readonly Cell[],
  header: string,
): number | 'missing' | 'duplicate' {
  const want = normaliseHeader(header);
  const hits: number[] = [];
  headerCells.forEach((c, i) => {
    if (typeof c === 'string' && normaliseHeader(c) === want) hits.push(i);
  });
  if (hits.length === 0) return 'missing';
  return hits.length > 1 ? 'duplicate' : (hits[0] ?? 'missing');
}

const fail = (
  issues: readonly Issue<ImportIssueCode>[],
  warnings: readonly Issue<FoodWarningCode>[] = [],
): AdaptResult => ({ ok: false, error: 'invalid', issues, warnings });

/** The first catalog entry (by id) that references each code. Order-independent. */
function entriesByCode(catalog: readonly CatalogEntry[], source: SourceConfig['source']) {
  const sorted = [...catalog].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const map = new Map<string, CatalogEntry>();
  const conflicts = new Set<string>();
  for (const e of sorted) {
    const code = e.refs[source];
    if (code === undefined) continue;
    const first = map.get(code);
    if (!first) map.set(code, e);
    else if (first.densityGPerMl !== e.densityGPerMl) conflicts.add(code);
  }
  return { map, conflicts };
}

/** Emits exactly one row per distinct referenced code, or fails closed with issues. */
export function adaptGrid(
  grid: Grid | null,
  config: SourceConfig,
  catalog: readonly CatalogEntry[],
): AdaptResult {
  if (grid === null) return fail([{ code: 'missingSheet', path: 'sheet' }]);
  const headerCells = grid[config.headerRow - 1] ?? [];
  const issues: Issue<ImportIssueCode>[] = [];
  const idx = new Map<string, number>();
  const locate = (key: string, header: string): void => {
    const i = findColumn(headerCells, header);
    if (i === 'missing') issues.push({ code: 'missingColumn', path: `columns.${key}` });
    else if (i === 'duplicate') issues.push({ code: 'duplicateColumn', path: `columns.${key}` });
    else idx.set(key, i);
  };
  locate('code', config.codeHeader);
  locate('name', config.nameHeader);
  for (const k of NUTRIENT_KEYS) locate(k, config.columns[k]);
  if (config.perMl) locate('perMl', config.perMl.header);
  if (issues.length > 0) return fail(issues);

  const at = (key: string): number => idx.get(key) ?? -1;
  const { map: wanted, conflicts } = entriesByCode(catalog, config.source);
  const found = new Map<string, readonly Cell[]>();
  const duplicated = new Set<string>();
  for (const row of grid.slice(config.headerRow)) {
    const code = text(row[at('code')]).trim();
    if (!wanted.has(code)) continue;
    if (found.has(code)) duplicated.add(code);
    else found.set(code, row);
  }

  const rows: ImportedRow[] = [];
  for (const [code, entry] of [...wanted].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const row = found.get(code);
    if (!row) {
      issues.push({ code: 'unknownCode', path: code });
      continue;
    }
    if (duplicated.has(code)) {
      issues.push({ code: 'duplicateCode', path: code });
      continue;
    }
    const name = cleanSourceName(text(row[at('name')]));
    if (name === '' || !isPlainText(name)) {
      issues.push({ code: 'badName', path: code });
      continue;
    }
    const perMl = text(row[at('perMl')]).trim().toLowerCase() === config.perMl?.value.toLowerCase();
    if (perMl && conflicts.has(code)) {
      issues.push({ code: 'densityConflict', path: code });
      continue;
    }
    if (perMl && entry.densityGPerMl === undefined) {
      issues.push({ code: 'needsDensity', path: code });
      continue;
    }
    const nutrients: Partial<Record<NutrientKey, number | null>> = {};
    const censored: Partial<Record<NutrientKey, CensoredValue>> = {};
    let bad = false;
    for (const k of NUTRIENT_KEYS) {
      const p = parseCell(row[at(k)]);
      if ('error' in p) {
        issues.push({ code: 'badCell', path: `${code}.${k}` });
        bad = true;
        continue;
      }
      nutrients[k] = p.value;
      if (p.censored !== undefined) censored[k] = p.censored;
    }
    if (bad) continue;
    let values = nutrients as Nutrients;
    let density: number | undefined;
    if (perMl && entry.densityGPerMl !== undefined) {
      density = entry.densityGPerMl;
      const basis = { ml: 100, densityGPerMl: density };
      const conv = per100g(values, basis);
      if (!conv.ok) {
        issues.push({ code: 'needsDensity', path: code });
        continue;
      }
      values = Object.fromEntries(
        NUTRIENT_KEYS.map((k) => [k, conv.value[k] === null ? null : round3(conv.value[k])]),
      ) as unknown as Nutrients;
      for (const k of NUTRIENT_KEYS) {
        const c = censored[k];
        if (typeof c === 'object') censored[k] = { lt: round3(c.lt / density) };
      }
    }
    const ordered = Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, values[k]])) as Nutrients;
    const cens = Object.fromEntries(
      NUTRIENT_KEYS.filter((k) => censored[k] !== undefined).map((k) => [k, censored[k]]),
    ) as Partial<Record<NutrientKey, CensoredValue>>;
    rows.push({
      code,
      name,
      nutrients: ordered,
      ...(Object.keys(cens).length > 0 ? { censored: cens } : {}),
      ...(density !== undefined ? { fromMlDensity: density } : {}),
    });
  }
  if (issues.length > 0) return fail(issues);

  const table: ImportedSourceTable = {
    source: config.source,
    version: config.version,
    licence: config.licence,
    attribution: config.attribution,
    file: { name: config.fileName, sha256: config.sha256 },
    columns: Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, config.columns[k]])) as Record<
      NutrientKey,
      string
    >,
    rows,
  };
  const v = validateSourceTable(table);
  if (!v.ok) return fail(v.errors, v.warnings);
  return { ok: true, value: table, warnings: v.warnings };
}
