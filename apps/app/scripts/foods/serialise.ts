import type { ImportedSourceTable } from '@prato/domain';

/** Deterministic JSON: one row per line, no timestamp, trailing newline. */
export function serialiseTable(t: ImportedSourceTable): string {
  const j = (v: unknown): string => JSON.stringify(v);
  const rows = t.rows.map(
    (r) =>
      `    ${j({
        code: r.code,
        name: r.name,
        nutrients: r.nutrients,
        ...(r.censored ? { censored: r.censored } : {}),
        ...(r.fromMlDensity !== undefined ? { fromMlDensity: r.fromMlDensity } : {}),
      })}`,
  );
  return [
    '{',
    `  "source": ${j(t.source)},`,
    `  "version": ${j(t.version)},`,
    `  "licence": ${j(t.licence)},`,
    `  "attribution": ${j(t.attribution)},`,
    `  "file": ${j(t.file)},`,
    `  "columns": ${j(t.columns)},`,
    '  "rows": [',
    ...(rows.length > 0 ? [rows.join(',\n')] : []),
    '  ]',
    '}',
    '',
  ].join('\n');
}
