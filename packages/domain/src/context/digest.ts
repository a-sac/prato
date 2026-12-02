/**
 * The MCP `context` digest (spec 013b): what Claude needs first, in a few hundred tokens. Pure: the
 * caller reads the clock and passes `now`. Ids never appear in the output; only display names,
 * the caller's role and the household's calendar date. Later items fill `plan`, `week` and
 * `pending` (and bump `v` if the shape changes).
 */
import { type IsoDate, localIsoDate } from '../dates';
import { HOUSEHOLD_MAX_MEMBERS } from '../household/invite';
import { isPlainText, toDigestLine } from '../text';

export const CONTEXT_DIGEST_VERSION = 1;
/** Same bounds as `person.display_name` and `household.name`. */
export const MAX_DIGEST_NAME_LENGTH = 60;
export const MAX_DIGEST_HOUSEHOLD_LENGTH = 80;
/** Upper bound on the rendered digest for every input (property-tested). */
export const MAX_DIGEST_CHARS = 1200;

export type DigestRole = 'owner' | 'partner';

export interface ContextDigestInput {
  /** Epoch milliseconds (the caller's clock). */
  readonly now: number;
  /** IANA zone of the household calendar. */
  readonly timeZone: string;
  readonly me: { readonly id: string; readonly name: string; readonly role: DigestRole };
  readonly household: { readonly id: string; readonly name: string | null };
  /** The other members of the caller's household (never the caller). */
  readonly others: readonly { readonly id: string; readonly name: string }[];
}

export interface ContextDigest {
  readonly v: typeof CONTEXT_DIGEST_VERSION;
  readonly today: IsoDate;
  readonly tz: string;
  readonly me: { readonly name: string; readonly role: DigestRole };
  readonly household: { readonly name: string | null; readonly others: readonly string[] };
  readonly plan: null;
  readonly week: null;
  readonly pending: readonly never[];
}

/** One digest line of at most `max` code points: line breaks fold, unsafe characters drop. */
function digestText(s: string, max: number): string {
  return Array.from(toDigestLine(s))
    .filter((ch) => isPlainText(ch))
    .slice(0, max)
    .join('');
}

export function contextDigest(input: ContextDigestInput): ContextDigest {
  return {
    v: CONTEXT_DIGEST_VERSION,
    today: localIsoDate(input.now, input.timeZone),
    tz: input.timeZone,
    me: { name: digestText(input.me.name, MAX_DIGEST_NAME_LENGTH), role: input.me.role },
    household: {
      name:
        input.household.name === null
          ? null
          : digestText(input.household.name, MAX_DIGEST_HOUSEHOLD_LENGTH),
      others: input.others
        .slice(0, HOUSEHOLD_MAX_MEMBERS - 1)
        .map((o) => digestText(o.name, MAX_DIGEST_NAME_LENGTH)),
    },
    plan: null,
    week: null,
    pending: [],
  };
}

/** Compact JSON: the one text block the `context` tool returns. */
export function renderContextDigest(digest: ContextDigest): string {
  return JSON.stringify(digest);
}
