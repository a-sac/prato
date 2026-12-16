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
import {
  casWrite as casDoc,
  DOC_WRITE_RETRIES,
  type DocRow,
  insertOnce,
  type Loaded,
  readDoc,
} from '../db/doc-store.ts';
import type { ScopedDb } from '../db/scoped.ts';

/** Reapplies after a lost compare-and-swap; the first attempt is not a retry. */
export const CONTEXT_WRITE_RETRIES = DOC_WRITE_RETRIES;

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

type Load<T> = (raw: unknown) => Loaded<T, ContextIssue>;

const invalid = (issues: readonly ContextIssue[] | undefined) => new StoredContextInvalid(issues);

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

async function read<T>(row: DocRow, load: Load<T>): Promise<Stored<T>> {
  const { value, rev } = await readDoc(row, load, invalid);
  return { context: value, rev };
}

async function casWrite<T>(
  row: DocRow,
  load: Load<T>,
  apply: (doc: T) => Loaded<T, ContextIssue>,
): Promise<WriteResult<T>> {
  const r = await casDoc(row, load, apply, invalid);
  return r.ok ? { ok: true, context: r.value, rev: r.rev } : r;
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
