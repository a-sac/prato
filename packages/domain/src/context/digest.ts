/**
 * The MCP `context` digest (spec 013b): what Claude needs first, in a few hundred tokens. Pure: the
 * caller reads the clock and passes `now`. Ids never appear in the output; only display names,
 * the caller's role and the household's calendar date. `plan` is the caller's own plan line
 * (spec 022); `supplements` is the caller's own count line (spec 025h, full adds today's entries);
 * `pending` holds the caller's own `planReview` entry while the plan-fit card is visible, and
 * `full` adds `planFit` (spec 025d). Later items fill `week` (and bump `v` if the shape changes).
 */
import { type IsoDate, localIsoDate } from '../dates';
import { HOUSEHOLD_MAX_MEMBERS } from '../household/invite';
import type { PlanFitDigest, PlanReviewPending } from '../plan-fit/digest';
import type { ContextPlanLine } from '../plan-rules/digest';
import type { SupplementDigest, SupplementDigestEntry } from '../supplements/digest';
import { isPlainText, toDigestLine } from '../text';
import { utf8CodePointBytes } from '../utf8';

export const CONTEXT_DIGEST_VERSION = 1;
/** Same bounds as `person.display_name` and `household.name`. */
export const MAX_DIGEST_NAME_LENGTH = 60;
export const MAX_DIGEST_HOUSEHOLD_LENGTH = 80;
/**
 * UTF-8 byte caps per string, so worst-case scripts (CJK, emoji, astral) stay within the 500-token
 * spec: the character caps alone allow ~4 bytes per character.
 */
export const MAX_DIGEST_NAME_BYTES = 90;
export const MAX_DIGEST_HOUSEHOLD_BYTES = 120;
/** Upper bound on the rendered brief digest (no `entries`) for every input (property-tested). */
export const MAX_DIGEST_CHARS = 1200;

export type DigestRole = 'owner' | 'partner';

export interface ContextDigestInput {
  /** Epoch milliseconds (the caller's clock). */
  readonly now: number;
  /** IANA zone of the household calendar. */
  readonly timeZone: string;
  /** Ids are optional and never rendered (the property tests pass them to prove it). */
  readonly me: { readonly id?: string; readonly name: string; readonly role: DigestRole };
  readonly household: { readonly id?: string; readonly name: string | null };
  /** The other members of the caller's household (never the caller). */
  readonly others: readonly { readonly id?: string; readonly name: string }[];
  /** The caller's own plan line (spec 022 AC10); absent or null before any plan exists. */
  readonly plan?: ContextPlanLine | null;
  /** The caller's own supplement line (spec 025h AC10); null without active supplements. */
  readonly supplements?: SupplementDigest | null;
  /** The caller's own plan-fit entry (spec 025d); only while the card is visible. */
  readonly planReview?: PlanReviewPending | null;
  /** `detail: "full"` only: the caller's own plan-fit kinds, mute and summary (spec 025d). */
  readonly planFit?: PlanFitDigest;
}

/** A `pending` entry: something the caller may want to act on. */
export type PendingItem = PlanReviewPending;

export interface ContextDigest {
  readonly v: typeof CONTEXT_DIGEST_VERSION;
  readonly today: IsoDate;
  readonly tz: string;
  readonly me: { readonly name: string; readonly role: DigestRole };
  readonly household: { readonly name: string | null; readonly others: readonly string[] };
  readonly plan: ContextPlanLine | null;
  readonly supplements: SupplementDigest | null;
  readonly week: null;
  readonly pending: readonly PendingItem[];
  readonly planFit?: PlanFitDigest;
}

/** `&` first, so an escaped `<` (`&lt;`) and a literal `&lt;` (`&amp;lt;`) stay distinguishable. */
const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

/**
 * Bytes `piece` adds to the rendered JSON: the UTF-8 length of every emitted code point, plus one
 * for each `"` or `\\` (JSON escapes them to two bytes).
 */
function emittedBytes(piece: string): number {
  let n = 0;
  for (const ch of Array.from(piece))
    n += utf8CodePointBytes(ch) + (ch === '"' || ch === '\\' ? 1 : 0);
  return n;
}

/**
 * How `<` and `>` leave the domain: `entity` writes `&lt;`/`&gt;` (and `&` as `&amp;`), as the
 * `context` digest does; `json` keeps them raw because the tool's JSON step writes them as
 * `\u003c`/`\u003e` (6 bytes each), so a name round-trips unchanged (ADR-077, ADR-086).
 */
export type DigestEscape = 'entity' | 'json';

/**
 * One digest line of at most `max` source code points whose EMITTED form (after `&`/`<`/`>` become
 * entities, or `<`/`>` JSON escapes, counting JSON's extra byte for `"` and `\\`) is at most
 * `maxBytes` UTF-8 bytes: line breaks fold and unsafe characters drop, so household-entered text
 * can never close or open a tag in the host's tool-result framing.
 */
function digestText(s: string, max: number, maxBytes: number, escape: DigestEscape): string {
  let out = '';
  let bytes = 0;
  let count = 0;
  for (const raw of Array.from(toDigestLine(s))) {
    if (!isPlainText(raw)) continue;
    const tag = raw === '<' || raw === '>';
    const ch = escape === 'entity' ? (ESCAPES[raw] ?? raw) : raw;
    const size = escape === 'json' && tag ? 6 : emittedBytes(ch);
    if (count + 1 > max || bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
    count++;
  }
  return out;
}

/**
 * One household-entered name (person, supplement) as a capped digest line: 60 characters and 90
 * emitted bytes. Shared by the `context` digest (`entity`) and the `log` tool (`json`).
 */
export function digestName(name: string, escape: DigestEscape = 'entity'): string {
  return digestText(name, MAX_DIGEST_NAME_LENGTH, MAX_DIGEST_NAME_BYTES, escape);
}

export function contextDigest(input: ContextDigestInput): ContextDigest {
  return {
    v: CONTEXT_DIGEST_VERSION,
    today: localIsoDate(input.now, input.timeZone),
    tz: input.timeZone,
    me: {
      name: digestName(input.me.name),
      role: input.me.role,
    },
    household: {
      name:
        input.household.name === null
          ? null
          : digestText(
              input.household.name,
              MAX_DIGEST_HOUSEHOLD_LENGTH,
              MAX_DIGEST_HOUSEHOLD_BYTES,
              'entity',
            ),
      others: input.others.slice(0, HOUSEHOLD_MAX_MEMBERS - 1).map((o) => digestName(o.name)),
    },
    plan: input.plan ? planLine(input.plan) : null,
    supplements: input.supplements ? supplementLine(input.supplements) : null,
    week: null,
    pending: input.planReview ? [planReviewLine(input.planReview)] : [],
    ...(input.planFit ? { planFit: planFitLine(input.planFit) } : {}),
  };
}

/** Copies only the known fields: a code, kind codes and a count. */
function planReviewLine(p: PlanReviewPending): PlanReviewPending {
  return { k: 'planReview', why: [...p.why], weeks: p.weeks };
}

/** Copies only the known fields; the summary is the domain's own (codes, dates and numbers). */
function planFitLine(p: PlanFitDigest): PlanFitDigest {
  return { kinds: [...p.kinds], muted: p.muted, summary: p.summary };
}

/** Copies only the plan line's known fields (numbers and an ISO date; never ids or text). */
function planLine(p: ContextPlanLine): ContextPlanLine {
  return {
    active: p.active && { version: p.active.version, effectiveFrom: p.active.effectiveFrom },
    draft: p.draft && { version: p.draft.version },
  };
}

/**
 * Copies only the known fields: counts (brief) and, for `full`, each entry with its name made one
 * escaped, capped digest line like every other household-entered name.
 */
function supplementLine(s: SupplementDigest): SupplementDigest {
  const counts = { due: s.due, taken: s.taken, skipped: s.skipped };
  if (!s.entries) return counts;
  return {
    ...counts,
    entries: s.entries.map((e): SupplementDigestEntry => ({
      name: digestName(e.name),
      dose: e.dose && { amount: e.dose.amount, unit: e.dose.unit },
      at: e.at,
      ...(e.slot === undefined ? {} : { slot: e.slot }),
      status: e.status,
      prescribed: e.prescribed,
    })),
  };
}

/** Compact JSON: the one text block the `context` tool returns. */
export function renderContextDigest(digest: ContextDigest): string {
  return JSON.stringify(digest);
}
