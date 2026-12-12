/**
 * Plan version store (spec 022 AC2). Uses only `scope`, `own` and `transaction` of the caller's
 * `ScopedDb` (012), typed as `PlanStoreDb` so a narrowed MCP capability can call it without `peer`,
 * `setSharing` or `invites` (ADR-074): every read and write is the caller's own `plan_rules_version` rows. The only writes are a new draft, a draft
 * overwrite (decided by the domain `saveDraft`) and deleting the open draft (spec 023 AC10). There
 * is no activate path here: that is `server/plan-activation/activate.ts` (023, safety 2).
 * Stored `content` was `validatePlanRules`-clean when written. `rev` (an open draft's `updatedAt`,
 * ISO with milliseconds) is the CAS token of the app's edits, activation and discard.
 */
import {
  applyPlanEdit,
  EMPTY_PLAN,
  saveDraft,
  type Issue,
  type PlanIssueCode,
  type PlanRulesContent,
  type PlanRulesVersion,
  type PlanSource,
  type VersionError,
  type VersionHistory,
} from '@prato/domain';
import { isUniqueViolation } from '../db/errors.ts';
import type { Clock } from '../db/invites.ts';
import type { ScopedDb } from '../db/scoped.ts';
import type { DraftRef, PlanEditRequest } from './parse.ts';

/** What the store reads and writes through: the caller's scope and own rows. */
export type PlanTxDb = Pick<ScopedDb, 'scope' | 'own'>;

/**
 * The minimum of `ScopedDb` the store needs. A full `ScopedDb` and the MCP capability (ADR-074)
 * satisfy it; the transaction callback needs only `scope` and `own`.
 */
export type PlanStoreDb = PlanTxDb & {
  transaction<T>(fn: (tx: PlanTxDb) => Promise<T>): Promise<T>;
};

/** Placeholder id for a new draft: the domain needs one, the database assigns the real one. */
const NEW_DRAFT_ID = 'new-draft';

export interface SaveDraftInput {
  readonly content: PlanRulesContent;
  readonly source: PlanSource;
}

export interface SavedDraft {
  readonly version: number;
  readonly basedOn: number | null;
  /** True when an open draft was overwritten (ADR-022). */
  readonly replaced: boolean;
}

export type SaveDraftResult =
  | { readonly ok: true; readonly value: SavedDraft }
  | {
      readonly ok: false;
      readonly error: 'invalid';
      readonly issues: readonly Issue<PlanIssueCode>[];
    }
  | { readonly ok: false; readonly error: 'conflict' | Exclude<VersionError, 'invalid'> };

/** A rival write won between our read and our write; the transaction rolls back. */
export class LostRace extends Error {
  override readonly name = 'LostRace';
}

function toVersion(r: Awaited<ReturnType<typeof selectRows>>[number]): PlanRulesVersion {
  return {
    id: r.id,
    personId: r.personId,
    version: r.version,
    status: r.status,
    basedOn: r.basedOn,
    source: r.source,
    effectiveFrom: r.effectiveFrom,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    activatedAt: r.activatedAt?.toISOString() ?? null,
    content: r.content as PlanRulesContent,
  };
}

const selectRows = (sdb: PlanTxDb) =>
  sdb.own.select('plan_rules_version', { orderBy: [{ column: 'version' }] });

/** The caller's versions, oldest first. */
export async function loadHistory(sdb: PlanTxDb): Promise<PlanRulesVersion[]> {
  return (await selectRows(sdb)).map(toVersion);
}

/**
 * The caller's active version and open draft only (at most two rows): what the `context` plan line
 * and the `plan_rules get` digest read. Superseded versions, and their content, are never loaded.
 */
export async function loadCurrent(sdb: PlanTxDb): Promise<PlanRulesVersion[]> {
  const rows = await sdb.own.select('plan_rules_version', {
    where: (c, o) => o.inArray(c.status, ['active', 'draft']),
    orderBy: [{ column: 'version' }],
  });
  return rows.map(toVersion);
}

/** The caller's open draft, if any. */
export const openDraft = (history: VersionHistory): PlanRulesVersion | undefined =>
  history.find((v) => v.status === 'draft');

/** True when `ref` names `draft` exactly (version and `rev`). */
export const matchesRef = (draft: PlanRulesVersion | undefined, ref: DraftRef | null): boolean =>
  draft === undefined
    ? ref === null
    : ref !== null && ref.version === draft.version && ref.rev === draft.updatedAt;

/**
 * A write time strictly after `prev` (an ISO instant), so every write moves `rev` even within one
 * millisecond: a CAS token must never repeat.
 */
export function after(at: Date, prev: string | undefined): Date {
  const floor = prev === undefined ? -Infinity : Date.parse(prev) + 1;
  return at.getTime() >= floor ? at : new Date(floor);
}

interface Ready {
  readonly ok: true;
  readonly value: SaveDraftInput;
}
type Prepared<F> = Ready | F;

interface Written {
  readonly saved: SavedDraft;
  readonly row: PlanRulesVersion;
}

/**
 * One save: `prepare` turns the caller's history into the content to save (or a failure), then
 * the domain `saveDraft` decides insert or overwrite. An overwrite is guarded by the draft's id,
 * status and `updated_at` as read, so any rival write in between is a `LostRace`.
 */
async function saveOnce<F extends { readonly ok: false }>(
  sdb: PlanTxDb,
  now: Date,
  prepare: (history: VersionHistory) => Prepared<F>,
): Promise<
  { readonly ok: true; readonly value: Written } | Exclude<SaveDraftResult, { ok: true }> | F
> {
  const history: VersionHistory = await loadHistory(sdb);
  const prepared = prepare(history);
  if (!prepared.ok) return prepared;
  const input = prepared.value;
  const current = openDraft(history);
  const at = after(now, current?.updatedAt);
  const r = saveDraft(history, sdb.scope.personId, {
    id: NEW_DRAFT_ID,
    content: input.content,
    source: input.source,
    at: at.toISOString(),
  });
  if (!r.ok) {
    return r.error === 'invalid'
      ? { ok: false, error: 'invalid', issues: r.issues ?? [] }
      : { ok: false, error: r.error };
  }
  const [draft] = r.value.changed;
  if (draft?.status !== 'draft') throw new Error('saveDraft changed a non-draft');
  const replaced = draft.id !== NEW_DRAFT_ID;
  // A fresh object: drizzle inspects the prototype of every written value.
  const content = { ...draft.content };
  let rows;
  if (replaced) {
    const readAt = new Date(current?.updatedAt ?? NaN);
    rows = await sdb.own.update(
      'plan_rules_version',
      { content, source: draft.source, updatedAt: at },
      (c, o) => o.and(o.eq(c.id, draft.id), o.eq(c.status, 'draft'), o.eq(c.updatedAt, readAt)),
    );
  } else {
    rows = await sdb.own.insert('plan_rules_version', {
      version: draft.version,
      status: 'draft',
      basedOn: draft.basedOn,
      source: draft.source,
      effectiveFrom: null,
      activatedAt: null,
      content,
      createdAt: at,
      updatedAt: at,
    });
  }
  const [row] = rows;
  if (rows.length !== 1 || !row) throw new LostRace();
  // 012 deferred the profile to the first plan: any member may import their own plan (ADR-018).
  if ((await sdb.own.count('nutrition_profile')) === 0)
    await sdb.own.insert('nutrition_profile', {});
  return {
    ok: true,
    value: {
      saved: { version: draft.version, basedOn: draft.basedOn, replaced },
      row: toVersion(row),
    },
  };
}

/**
 * Saves `input` as the caller's single open draft in one transaction. A rival write (23505 on the
 * version or draft index, or a vanished draft) retries once from a fresh read, then `conflict`.
 */
export async function saveDraftFor(
  sdb: PlanStoreDb,
  clock: Clock,
  input: SaveDraftInput,
): Promise<SaveDraftResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await sdb.transaction((tx) =>
        saveOnce<never>(tx, clock(), () => ({ ok: true, value: input })),
      );
      return r.ok ? { ok: true, value: r.value.saved } : r;
    } catch (e) {
      if (!(e instanceof LostRace) && !isUniqueViolation(e)) throw e;
    }
  }
  return { ok: false, error: 'conflict' };
}

export type EditDraftResult =
  | { readonly ok: true; readonly value: PlanRulesVersion }
  | { readonly ok: false; readonly error: 'changed' | 'badIndex' }
  | Exclude<SaveDraftResult, { ok: true } | { error: 'conflict' }>;

const CHANGED = { ok: false, error: 'changed' } as const;

/**
 * Applies one app edit (spec 023 AC8) in one transaction: `expect` must name the open draft
 * (`null`: there is none), the edit applies to the draft, else the active plan, else
 * `EMPTY_PLAN`, and the result is saved as the draft (source kept, `manual` for a new one). A
 * rival write in between (lost guard or `23505`) is `changed`; there is no retry.
 */
export async function editDraftFor(
  sdb: PlanStoreDb,
  clock: Clock,
  { expect, edit }: PlanEditRequest,
): Promise<EditDraftResult> {
  try {
    const r = await sdb.transaction((tx) =>
      saveOnce<{ readonly ok: false; readonly error: 'changed' | 'badIndex' } | EditInvalid>(
        tx,
        clock(),
        (history) => {
          const draft = openDraft(history);
          if (!matchesRef(draft, expect)) return CHANGED;
          const active = history.find((v) => v.status === 'active');
          const applied = applyPlanEdit(draft?.content ?? active?.content ?? EMPTY_PLAN, edit);
          if (!applied.ok)
            return applied.error === 'badIndex'
              ? { ok: false, error: 'badIndex' }
              : { ok: false, error: 'invalid', issues: applied.issues ?? [] };
          return { ok: true, value: { content: applied.value, source: draft?.source ?? 'manual' } };
        },
      ),
    );
    return r.ok ? { ok: true, value: r.value.row } : r;
  } catch (e) {
    if (e instanceof LostRace || isUniqueViolation(e)) return CHANGED;
    throw e;
  }
}

interface EditInvalid {
  readonly ok: false;
  readonly error: 'invalid';
  readonly issues: readonly Issue<PlanIssueCode>[];
}

export type DiscardDraftResult =
  { readonly ok: true } | { readonly ok: false; readonly error: 'notFound' | 'changed' };

/**
 * Deletes the caller's open draft named by `ref` (spec 023 AC10): `notFound` when there is no
 * draft or it has another version, `changed` when its `rev` moved. The delete is guarded by
 * status, version and `updated_at`, so active and superseded rows are never deleted.
 */
export async function discardDraftFor(
  sdb: PlanStoreDb,
  ref: DraftRef,
): Promise<DiscardDraftResult> {
  return sdb.transaction(async (tx) => {
    const draft = openDraft(await loadCurrent(tx));
    if (draft?.version !== ref.version) return { ok: false, error: 'notFound' };
    if (draft.updatedAt !== ref.rev) return CHANGED;
    const rows = await tx.own.delete('plan_rules_version', (c, o) =>
      o.and(
        o.eq(c.id, draft.id),
        o.eq(c.status, 'draft'),
        o.eq(c.version, ref.version),
        o.eq(c.updatedAt, new Date(draft.updatedAt)),
      ),
    );
    return rows.length === 1 ? { ok: true } : CHANGED;
  });
}
