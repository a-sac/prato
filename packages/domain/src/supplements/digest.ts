import { digestName } from '../context/digest';
import type { IsoDate } from '../dates';
import type { DayType, SlotKind } from '../plan-rules/types';
import { isActiveOn, isPrescribed, todayList } from './schedule';
import { supplementKey } from './validate';
import type { Dose, LogStatus, Supplement, SupplementLog, Timing } from './types';

export interface SupplementDigestEntry {
  readonly name: string;
  readonly dose: Dose | null;
  readonly at: Timing;
  readonly slot?: SlotKind;
  readonly status: LogStatus | null;
  readonly prescribed: boolean;
}

export interface SupplementDigest {
  readonly due: number;
  readonly taken: number;
  readonly skipped: number;
  /** Only with `detail: 'full'`. Names are JSON string values, never joined into lines. */
  readonly entries?: readonly SupplementDigestEntry[];
}

/** Counts over today's `due` group; null when the person has no active supplements. */
export function supplementDigest(
  items: readonly Supplement[],
  logs: readonly SupplementLog[],
  today: IsoDate,
  dayType: DayType | null,
  detail: 'brief' | 'full' = 'brief',
): SupplementDigest | null {
  if (!items.some((s) => isActiveOn(s, today))) return null;
  const list = todayList(items, logs, today, dayType);
  const due = list.filter((e) => e.group === 'due');
  const counts = {
    due: due.length,
    taken: due.filter((e) => e.status === 'taken').length,
    skipped: due.filter((e) => e.status === 'skipped').length,
  };
  if (detail === 'brief') return counts;
  const prescribed = new Set(items.filter(isPrescribed).map((s) => s.id));
  return {
    ...counts,
    entries: list.map((e) => ({
      name: e.name,
      dose: e.dose,
      at: e.timing.at,
      ...(e.timing.slot === undefined ? {} : { slot: e.timing.slot }),
      status: e.status,
      prescribed: prescribed.has(e.id),
    })),
  };
}

/**
 * Total cost of the `log` tool's `known` list, in quarter tokens (a pessimistic cl100k proxy, see
 * `nameCost`). 30 × 60-character Latin names fit; astral CJK, emoji or all-markup names stop early
 * and the rest are counted in `more`, so the response stays within the 800-token brief budget.
 */
export const MAX_KNOWN_NAMES_COST = 2300;

/**
 * Quarter tokens for one `json`-escaped name: ASCII letters, digits and spaces 1; other ASCII 4;
 * `<`/`>` 12 (emitted as `\u003c`/`\u003e`); non-ASCII 4 per UTF-8 byte.
 */
function nameCost(name: string): number {
  let total = 0;
  for (const ch of Array.from(name)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === '<' || ch === '>') total += 12;
    else if (cp >= 0x80) total += 4 * (cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);
    else total += /[A-Za-z0-9 ]/.test(ch) ? 1 : 4;
  }
  return total;
}

/**
 * The person's active names on `today`, in name-key order, each capped by `digestName(_, 'json')`;
 * the list stops before `MAX_KNOWN_NAMES_COST` and `more` counts the names left out.
 */
export function activeSupplementNames(
  items: readonly Supplement[],
  today: IsoDate,
): { known: string[]; more: number } {
  const names = items
    .filter((s) => isActiveOn(s, today))
    .map((s) => ({ key: supplementKey(s.spec.name), name: s.spec.name }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const known: string[] = [];
  let spent = 0;
  for (const n of names) {
    const capped = digestName(n.name, 'json');
    const cost = nameCost(capped);
    if (spent + cost > MAX_KNOWN_NAMES_COST) break;
    known.push(capped);
    spent += cost;
  }
  return { known, more: names.length - known.length };
}
