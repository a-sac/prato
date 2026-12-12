/**
 * Plan-fit store (spec 025d, ADR-099): the caller's own `plan_fit` document, read and written only
 * through `sdb.own`. The stored document is untrusted until `validatePlanFitDoc` accepts it; one
 * that fails is a 500 and is never overwritten. Writes are read–apply–compare-and-swap on `rev`
 * (029b): an unchanged read never writes, and a lost race is retried, then served from memory.
 *
 * - A person without an active plan, or without an estimate and a stored row, gets a hidden view
 *   and no row.
 * - `readOnly` (the MCP path) records today's observation in memory only and never writes.
 * - Nothing here logs a value: errors carry issue codes only.
 */
import {
  applyPlanFitAction,
  DEFAULT_PLAN_FIT_PREFS,
  evaluatePlanFit,
  type IsoDate,
  observe,
  type PlanFitAction,
  type PlanFitDoc,
  type PlanFitStatus,
  type PlanFitSummary,
  type PlanFitView,
  planFitSummary,
  planFitView,
  type PlanRulesVersion,
  recordObservation,
  validatePlanFitDoc,
} from '@prato/domain';
import { isUniqueViolation } from '../db/errors.ts';
import { planFitInputs, type PlanFitInputs, type PlanFitTxDb } from './inputs.ts';

/** Reapplies after a lost compare-and-swap; the first attempt is not a retry. */
export const PLAN_FIT_WRITE_RETRIES = 3;

export const EMPTY_PLAN_FIT_DOC: PlanFitDoc = {
  v: 1,
  timeline: [],
  prefs: DEFAULT_PLAN_FIT_PREFS,
};

/** A stored document that fails validation. Carries issue codes only, never paths or values. */
export class StoredPlanFitInvalid extends Error {
  override readonly name = 'StoredPlanFitInvalid';
  constructor(readonly codes: readonly string[]) {
    super('plan_fit_doc_invalid');
  }
}

/** What `GET /api/me/plan-fit` and the actions return. */
export interface PlanFitState {
  readonly enabled: boolean;
  readonly view: PlanFitView;
  readonly summary: PlanFitSummary | null;
}

/** The state plus the status, for the MCP digest. */
export interface PlanFitRead extends PlanFitState {
  readonly status: PlanFitStatus;
  readonly today: IsoDate;
}

interface StoredDoc {
  readonly doc: PlanFitDoc;
  /** `null` when there is no row yet. */
  readonly rev: number | null;
}

async function readDoc(sdb: PlanFitTxDb): Promise<StoredDoc> {
  const [row] = await sdb.own.select('plan_fit', { limit: 1 });
  if (!row) return { doc: EMPTY_PLAN_FIT_DOC, rev: null };
  const v = validatePlanFitDoc(row.doc);
  if (!v.ok) {
    const codes = [...new Set((v.issues ?? []).map((i) => i.code))].sort();
    console.error(`plan_fit_stored_invalid:${codes.join(',')}`);
    throw new StoredPlanFitInvalid(codes);
  }
  return { doc: v.value, rev: row.rev };
}

/** Inserts the first row, or compares-and-swaps on `rev`. False when a rival moved first. */
async function writeDoc(sdb: PlanFitTxDb, doc: PlanFitDoc, rev: number | null): Promise<boolean> {
  if (rev === null) {
    try {
      await sdb.own.insert('plan_fit', { doc, rev: 1 });
      return true;
    } catch (e) {
      if (isUniqueViolation(e)) return false;
      throw e;
    }
  }
  const rows = await sdb.own.update('plan_fit', { doc, rev: rev + 1 }, (c, o) => o.eq(c.rev, rev));
  return rows.length > 0;
}

const NO_STATUS: PlanFitStatus = { kinds: [], planVersion: null };

interface Computed extends PlanFitRead {
  readonly doc: PlanFitDoc;
  /** The timeline gained or replaced an entry. */
  readonly changed: boolean;
}

/**
 * Records today's observation in `stored` and evaluates it. Hidden, unchanged and without a
 * summary when there is no active plan, or no estimate and no stored row yet.
 */
function compute(stored: StoredDoc, inputs: PlanFitInputs, today: IsoDate): Computed {
  const { doc } = stored;
  const hidden = (): Computed => ({
    doc,
    changed: false,
    status: NO_STATUS,
    today,
    enabled: doc.prefs.enabled,
    view: planFitView(NO_STATUS, doc.prefs, today),
    summary: null,
  });
  if (!inputs.observe || (!inputs.hasEstimate && stored.rev === null)) return hidden();
  const rec = recordObservation(doc.timeline, observe(inputs.observe));
  // An entry dated after today (a clock moved back) is kept as is and never overwritten.
  const timeline = rec.ok ? rec.value.timeline : doc.timeline;
  const changed = rec.ok && rec.value.changed;
  const status = evaluatePlanFit({ timeline, logged: inputs.logged, today });
  return {
    doc: { ...doc, timeline },
    changed,
    status,
    today,
    enabled: doc.prefs.enabled,
    view: planFitView(status, doc.prefs, today),
    summary: planFitSummary({ status, timeline, logged: inputs.logged, today }),
  };
}

const state = ({ enabled, view, summary }: PlanFitState): PlanFitState => ({
  enabled,
  view,
  summary,
});

/**
 * The caller's plan fit for `today`. Appends a changed observation with the CAS loop (after the
 * retries it serves the in-memory result without writing); `readOnly` never writes (MCP). `current`
 * is the caller's already-loaded plan versions, when the caller has them.
 */
export async function readPlanFit(
  sdb: PlanFitTxDb,
  today: IsoDate,
  { readOnly = false, current }: { readOnly?: boolean; current?: readonly PlanRulesVersion[] } = {},
): Promise<PlanFitRead> {
  const inputs = await planFitInputs(sdb, today, current);
  let stored = await readDoc(sdb);
  let c = compute(stored, inputs, today);
  if (readOnly) return c;
  for (let attempt = 0; c.changed && attempt <= PLAN_FIT_WRITE_RETRIES; attempt++) {
    if (await writeDoc(sdb, c.doc, stored.rev)) return c;
    stored = await readDoc(sdb);
    c = compute(stored, inputs, today);
  }
  return c;
}

export type PlanFitActionResult =
  | { readonly ok: true; readonly value: PlanFitState }
  | { readonly ok: false; readonly error: 'nothingToAck' | 'conflict' };

/**
 * Applies `action` to the caller's prefs (025c AC7) on today's evaluation and stores the result
 * (the observation too). `nothingToAck` for `reviewed` with nothing raised; `conflict` after the
 * retries.
 */
export async function planFitActionFor(
  sdb: PlanFitTxDb,
  action: PlanFitAction,
  today: IsoDate,
): Promise<PlanFitActionResult> {
  const inputs = await planFitInputs(sdb, today);
  for (let attempt = 0; attempt <= PLAN_FIT_WRITE_RETRIES; attempt++) {
    const stored = await readDoc(sdb);
    const c = compute(stored, inputs, today);
    const r = applyPlanFitAction(c.doc.prefs, action, { today, status: c.status });
    if (!r.ok) return { ok: false, error: r.error };
    const doc: PlanFitDoc = { ...c.doc, prefs: r.value };
    const view = planFitView(c.status, r.value, today);
    const value = state({ enabled: r.value.enabled, view, summary: c.summary });
    // Nothing new to store (a repeated action, or a default pref without a row).
    if (!c.changed && samePrefs(stored.doc, doc)) return { ok: true, value };
    if (await writeDoc(sdb, doc, stored.rev)) return { ok: true, value };
  }
  return { ok: false, error: 'conflict' };
}

function samePrefs(a: PlanFitDoc, b: PlanFitDoc): boolean {
  return JSON.stringify(a.prefs) === JSON.stringify(b.prefs);
}
