/**
 * Household and person context store (spec 029b, ADR-016/017). Uses only the `ScopedDb`
 * capability: the household document through `sdb.shared`, the caller's private document through
 * `sdb.own`. Stored documents are untrusted until the pure `load*` accepts them; one that fails is
 * an error and is never overwritten. Writes are read–apply–compare-and-swap on `rev`.
 */
import {
  applyHouseholdOps,
  applyPersonOps,
  type ContextIssue,
  type HouseholdContext,
  type HouseholdOp,
  type IsoDate,
  loadHouseholdContext,
  loadPersonContext,
  type PersonContext,
  type PersonOp,
} from '@prato/domain';
import { isUniqueViolation } from '../db/errors.ts';
import type { ScopedDb } from '../db/scoped.ts';

/** Reapplies after a lost compare-and-swap; the first attempt is not a retry. */
export const CONTEXT_WRITE_RETRIES = 3;

/** A stored document that fails `load*`. Carries issue codes only, never paths or values. */
export class StoredContextInvalid extends Error {
  override readonly name = 'StoredContextInvalid';
  readonly codes: readonly string[];
  constructor(issues: readonly ContextIssue[] | undefined) {
    super('context_doc_invalid');
    this.codes = [...new Set((issues ?? []).map((i) => i.code))].sort();
  }
}

export interface Stored<T> {
  context: T;
  rev: number;
}

export type WriteResult<T> =
  | ({ ok: true } & Stored<T>)
  | { ok: false; code: 'invalid'; issues: readonly ContextIssue[] }
  | { ok: false; code: 'conflict' };

export interface WriteDeps {
  today: IsoDate;
  newId: () => string;
  /** The household's live store ids, loaded only when an op names a main store (064b). */
  storeIds?: readonly string[];
}

type Loaded<T> = { ok: true; value: T } | { ok: false; issues?: readonly ContextIssue[] };

/** One document row, addressed through the scoped capability. */
interface DocRow {
  read(): Promise<{ doc: unknown; rev: number } | null>;
  /** False when a rival inserted first (23505). */
  insert(doc: unknown): Promise<boolean>;
  /** False when `rev` moved since the read (zero rows updated). */
  update(doc: unknown, rev: number): Promise<boolean>;
}

async function insertOnce(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (e) {
    if (isUniqueViolation(e)) return false;
    throw e;
  }
}

function householdRow(sdb: ScopedDb): DocRow {
  return {
    read: async () => (await sdb.shared.select('household_context', { limit: 1 }))[0] ?? null,
    insert: (doc) => insertOnce(() => sdb.shared.insert('household_context', { doc, rev: 1 })),
    update: async (doc, rev) =>
      (
        await sdb.shared.update('household_context', { doc, rev: rev + 1 }, (c, o) =>
          o.eq(c.rev, rev),
        )
      ).length > 0,
  };
}

function personRow(sdb: ScopedDb): DocRow {
  return {
    read: async () => (await sdb.own.select('person_context', { limit: 1 }))[0] ?? null,
    insert: (doc) => insertOnce(() => sdb.own.insert('person_context', { doc, rev: 1 })),
    update: async (doc, rev) =>
      (await sdb.own.update('person_context', { doc, rev: rev + 1 }, (c, o) => o.eq(c.rev, rev)))
        .length > 0,
  };
}

function loaded<T>(r: Loaded<T>): T {
  if (!r.ok) throw new StoredContextInvalid(r.issues);
  return r.value;
}

async function read<T>(row: DocRow, load: (raw: unknown) => Loaded<T>): Promise<Stored<T>> {
  const stored = await row.read();
  return { context: loaded(load(stored?.doc ?? null)), rev: stored?.rev ?? 0 };
}

async function casWrite<T>(
  row: DocRow,
  load: (raw: unknown) => Loaded<T>,
  apply: (doc: T) => Loaded<T>,
): Promise<WriteResult<T>> {
  for (let attempt = 0; attempt <= CONTEXT_WRITE_RETRIES; attempt++) {
    const stored = await row.read();
    const next = apply(loaded(load(stored?.doc ?? null)));
    if (!next.ok) return { ok: false, code: 'invalid', issues: next.issues ?? [] };
    const written = stored
      ? await row.update(next.value, stored.rev)
      : await row.insert(next.value);
    if (written) return { ok: true, context: next.value, rev: stored ? stored.rev + 1 : 1 };
  }
  return { ok: false, code: 'conflict' };
}

async function memberIds(sdb: ScopedDb): Promise<string[]> {
  return (await sdb.members()).map((m) => m.id);
}

export async function readHouseholdContext(
  sdb: ScopedDb,
  today: IsoDate,
): Promise<Stored<HouseholdContext>> {
  const ids = await memberIds(sdb);
  return read(householdRow(sdb), (raw) => loadHouseholdContext(raw, ids, today));
}

export function readPersonContext(sdb: ScopedDb, today: IsoDate): Promise<Stored<PersonContext>> {
  return read(personRow(sdb), (raw) => loadPersonContext(raw, today));
}

/** `ops` is the untrusted request value; the domain checks its shape. */
export async function writeHouseholdOps(
  sdb: ScopedDb,
  ops: unknown,
  { today, newId, storeIds }: WriteDeps,
): Promise<WriteResult<HouseholdContext>> {
  const ids = await memberIds(sdb);
  return casWrite(
    householdRow(sdb),
    (raw) => loadHouseholdContext(raw, ids, today),
    (doc) =>
      applyHouseholdOps(doc, ops as readonly HouseholdOp[], {
        memberIds: ids,
        newId,
        ...(storeIds ? { storeIds } : {}),
      }),
  );
}

export function writePersonOps(
  sdb: ScopedDb,
  ops: unknown,
  { today, newId }: WriteDeps,
): Promise<WriteResult<PersonContext>> {
  return casWrite(
    personRow(sdb),
    (raw) => loadPersonContext(raw, today),
    (doc) => applyPersonOps(doc, ops as readonly PersonOp[], { newId }),
  );
}
