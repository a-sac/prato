/**
 * Plan version store (spec 022 AC2). Uses only `scope`, `own` and `transaction` of the caller's
 * `ScopedDb` (012), typed as `PlanStoreDb` so a narrowed MCP capability can call it without `peer`,
 * `setSharing` or `invites` (ADR-074): every read and write is the caller's own `plan_rules_version` rows. The only writes are a new draft or a draft
 * overwrite, decided by the domain `saveDraft`; there is no activate path here (023, safety 2).
 * Stored `content` was `validatePlanRules`-clean when written.
 */
import {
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

/** A rival write won between our read and our write; the transaction rolls back and we retry. */
class LostRace extends Error {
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

async function saveOnce(sdb: PlanTxDb, at: Date, input: SaveDraftInput): Promise<SaveDraftResult> {
  const history: VersionHistory = await loadHistory(sdb);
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
  if (replaced) {
    const rows = await sdb.own.update(
      'plan_rules_version',
      { content, source: draft.source, updatedAt: at },
      (c, o) => o.and(o.eq(c.id, draft.id), o.eq(c.status, 'draft')),
    );
    if (rows.length !== 1) throw new LostRace();
  } else {
    await sdb.own.insert('plan_rules_version', {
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
  // 012 deferred the profile to the first plan: any member may import their own plan (ADR-018).
  if ((await sdb.own.count('nutrition_profile')) === 0)
    await sdb.own.insert('nutrition_profile', {});
  return { ok: true, value: { version: draft.version, basedOn: draft.basedOn, replaced } };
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
      return await sdb.transaction((tx) => saveOnce(tx, clock(), input));
    } catch (e) {
      if (!(e instanceof LostRace) && !isUniqueViolation(e)) throw e;
    }
  }
  return { ok: false, error: 'conflict' };
}
