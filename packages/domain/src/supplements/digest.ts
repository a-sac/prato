import type { IsoDate } from '../dates';
import type { DayType, SlotKind } from '../plan-rules/types';
import { isActiveOn, isPrescribed, todayList } from './schedule';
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
