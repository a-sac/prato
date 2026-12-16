/**
 * One validated jsonb document per row, read and written with compare-and-swap on `rev` (029b,
 * shared by the context store and the food-prefs store, 028b). A row is addressed through a scoped
 * capability by its caller; this module never sees `Db`. A stored document is untrusted until the
 * caller's `load` accepts it; one that fails is an error (`invalid`) and is never overwritten.
 */
import { isUniqueViolation } from './errors.ts';

/** Reapplies after a lost compare-and-swap; the first attempt is not a retry. */
export const DOC_WRITE_RETRIES = 3;

/** One document row, addressed through the scoped capability. */
export interface DocRow {
  read(): Promise<{ doc: unknown; rev: number } | null>;
  /** False when a rival inserted first (23505). */
  insert(doc: unknown): Promise<boolean>;
  /** False when `rev` moved since the read (zero rows updated). */
  update(doc: unknown, rev: number): Promise<boolean>;
}

/** A loader or apply result: the domain's `Result` shape, issues only on failure. */
export type Loaded<T, I> = { ok: true; value: T } | { ok: false; issues?: readonly I[] };

export type DocWriteResult<T, I> =
  | { ok: true; value: T; rev: number }
  | { ok: false; code: 'invalid'; issues: readonly I[] }
  | { ok: false; code: 'conflict' };

/** Runs an insert; false on a unique violation (a rival inserted first). */
export async function insertOnce(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (e) {
    if (isUniqueViolation(e)) return false;
    throw e;
  }
}

/**
 * Loads a read row: no row is `load(null)` (the defaults); a present row whose doc is nullish (a
 * jsonb `null`) is invalid, so it fails closed instead of reading as the defaults.
 */
function loadRow<T, I>(
  stored: { doc: unknown } | null,
  load: (raw: unknown) => Loaded<T, I>,
): Loaded<T, I> {
  if (!stored) return load(null);
  if (stored.doc === null || stored.doc === undefined) return { ok: false };
  return load(stored.doc);
}

/** `invalid` builds the error thrown for a stored document that fails `load`. */
export async function readDoc<T, I>(
  row: DocRow,
  load: (raw: unknown) => Loaded<T, I>,
  invalid: (issues: readonly I[] | undefined) => Error,
): Promise<{ value: T; rev: number }> {
  const stored = await row.read();
  const r = loadRow(stored, load);
  if (!r.ok) throw invalid(r.issues);
  return { value: r.value, rev: stored?.rev ?? 0 };
}

/** Read, apply, compare-and-swap; reapplies up to `DOC_WRITE_RETRIES` times after a lost race. */
export async function casWrite<T, I>(
  row: DocRow,
  load: (raw: unknown) => Loaded<T, I>,
  apply: (doc: T) => Loaded<T, I>,
  invalid: (issues: readonly I[] | undefined) => Error,
): Promise<DocWriteResult<T, I>> {
  for (let attempt = 0; attempt <= DOC_WRITE_RETRIES; attempt++) {
    const stored = await row.read();
    const current = loadRow(stored, load);
    if (!current.ok) throw invalid(current.issues);
    const next = apply(current.value);
    if (!next.ok) return { ok: false, code: 'invalid', issues: next.issues ?? [] };
    const written = stored
      ? await row.update(next.value, stored.rev)
      : await row.insert(next.value);
    if (written) return { ok: true, value: next.value, rev: stored ? stored.rev + 1 : 1 };
  }
  return { ok: false, code: 'conflict' };
}
