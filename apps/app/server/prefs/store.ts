/**
 * The caller's own food preferences (spec 028b, ADR-110). Uses only `sdb.own` (the caller's row of
 * `food_prefs`), so it takes no person argument and can never read or write the other member's
 * document. A stored document is untrusted until `loadFoodPrefs` accepts it; one that fails is
 * `StoredPrefsInvalid` (codes only) and is never overwritten. Writes are read–apply–CAS on `rev`.
 * The planner reads every member's row only through `sdb.weekPlanning` (`server/db/weeks.ts`).
 */
import {
  applyFoodPrefsOps,
  type FoodPrefsIssue,
  loadFoodPrefs,
  type Sensitivity,
  type SensitivityLevel,
  type ValidFoodPrefs,
} from '@prato/domain';
import { casWrite, type DocRow, insertOnce, readDoc } from '../db/doc-store.ts';
import type { ScopedDb } from '../db/scoped.ts';

/** A stored prefs document that fails `loadFoodPrefs`. Issue codes only, never paths or values. */
export class StoredPrefsInvalid extends Error {
  override readonly name = 'StoredPrefsInvalid';
  readonly codes: readonly string[];
  constructor(issues: readonly FoodPrefsIssue[] | undefined) {
    super('prefs_doc_invalid');
    this.codes = [...new Set((issues ?? []).map((i) => i.code))].sort();
  }
}

export type PrefsWriteResult =
  | { ok: true; prefs: ValidFoodPrefs; rev: number }
  | { ok: false; code: 'invalid'; issues: readonly FoodPrefsIssue[] }
  | { ok: false; code: 'conflict' };

const invalid = (issues: readonly FoodPrefsIssue[] | undefined) => new StoredPrefsInvalid(issues);

function ownRow(sdb: ScopedDb): DocRow {
  return {
    read: async () => (await sdb.own.select('food_prefs', { limit: 1 }))[0] ?? null,
    insert: (doc) => insertOnce(() => sdb.own.insert('food_prefs', { doc, rev: 1 })),
    update: async (doc, rev) =>
      (await sdb.own.update('food_prefs', { doc, rev: rev + 1 }, (c, o) => o.eq(c.rev, rev)))
        .length > 0,
  };
}

/** The caller's prefs and row `rev`; no row is the defaults at `rev: 0` (nothing is written). */
export async function readFoodPrefs(
  sdb: ScopedDb,
): Promise<{ prefs: ValidFoodPrefs; rev: number }> {
  const { value, rev } = await readDoc(ownRow(sdb), loadFoodPrefs, invalid);
  return { prefs: value, rev };
}

/** `ops` is the untrusted request value; the domain checks its shape and every food id. */
export async function writeFoodPrefsOps(
  sdb: ScopedDb,
  ops: unknown,
  isFood: (foodId: string) => boolean,
): Promise<PrefsWriteResult> {
  const r = await casWrite(
    ownRow(sdb),
    loadFoodPrefs,
    (doc) => applyFoodPrefsOps(doc, ops, { isFood }),
    invalid,
  );
  return r.ok ? { ok: true, prefs: r.value, rev: r.rev } : r;
}

/** Whether the caller has an active plan (its slots then decide the caller's meals, 030b). */
export async function hasActivePlan(sdb: ScopedDb): Promise<boolean> {
  const rows = await sdb.own.select('plan_rules_version', {
    where: (c, o) => o.eq(c.status, 'active'),
    limit: 1,
  });
  return rows.length > 0;
}

/** The caller's own validated prefs via `sdb.own`; a present row with a nullish doc fails closed. */
async function ownLoaded(sdb: Pick<ScopedDb, 'own'>): Promise<ValidFoodPrefs> {
  const [row] = await sdb.own.select('food_prefs', { limit: 1 });
  // A present row with a nullish doc fails closed (never "no sensitivities").
  if (row && (row.doc === null || row.doc === undefined)) throw invalid(undefined);
  const loaded = loadFoodPrefs(row?.doc ?? null);
  if (!loaded.ok) throw invalid(loaded.issues);
  return loaded.value;
}

/**
 * The caller's whole validated prefs for their own taste deck (028e). Like `ownSensitivities` it
 * takes no person argument and reads only `sdb.own`; a stored doc that fails to load throws
 * `StoredPrefsInvalid`. No `rev`: callers of this hook never write.
 */
export async function ownFoodPrefs(sdb: Pick<ScopedDb, 'own'>): Promise<ValidFoodPrefs> {
  return ownLoaded(sdb);
}

/**
 * 025i1's hook (spec 028 AC8): the caller's own stored sensitivities, `[]` without a row. It takes
 * no person argument, so it can never return the other member's. A stored doc that fails to load
 * throws `StoredPrefsInvalid`, like every other read of it.
 */
export async function ownSensitivities(
  sdb: Pick<ScopedDb, 'own'>,
): Promise<{ id: Sensitivity; level: SensitivityLevel }[]> {
  return (await ownLoaded(sdb)).sensitivities.map((s) => ({ id: s.id, level: s.level }));
}

/**
 * The caller's own sensitivities and excluded foods for their plan-fit badge (033d, 028b). Like
 * `ownSensitivities` it takes no person argument and reads only `sdb.own`; a stored doc that
 * fails to load throws `StoredPrefsInvalid`.
 */
export async function ownAvoidPrefs(sdb: Pick<ScopedDb, 'own'>): Promise<{
  sensitivities: { id: Sensitivity; level: SensitivityLevel }[];
  excludedFoodIds: string[];
}> {
  const prefs = await ownLoaded(sdb);
  return {
    sensitivities: prefs.sensitivities.map((s) => ({ id: s.id, level: s.level })),
    excludedFoodIds: [...prefs.excludedFoodIds],
  };
}
