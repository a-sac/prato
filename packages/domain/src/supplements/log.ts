import { addDays, isIsoDate, type IsoDate } from '../dates';
import type { Issue, Result } from '../result';
import { LOG_WINDOW_DAYS } from './bounds';
import { isActiveOn } from './schedule';
import type { LogStatus, Supplement } from './types';
import { supplementKey, type SupplementIssueCode } from './validate';

export interface LogOp {
  readonly supplementId: string;
  readonly date: IsoDate;
  readonly status: LogStatus | null;
}

export interface LogDecision {
  readonly kind: 'upsert' | 'clear';
  readonly supplementId: string;
  readonly date: IsoDate;
  readonly status?: LogStatus;
}

/** Decides one log write. Pure: the caller applies the decision (one log per item per day). */
export function logDecision(
  items: readonly Supplement[],
  op: LogOp,
  today: IsoDate,
): Result<LogDecision, 'invalid', SupplementIssueCode> {
  const fail = (
    code: SupplementIssueCode,
    path: string,
  ): Result<LogDecision, 'invalid', SupplementIssueCode> => {
    const issue: Issue<SupplementIssueCode> = { code, path };
    return { ok: false, error: 'invalid', issues: [issue] };
  };
  const o = op as unknown as Record<string, unknown> | null;
  const status = o?.status;
  if (status !== null && status !== 'taken' && status !== 'skipped')
    return fail('badShape', 'status');
  const item = items.find((s) => s.id === o?.supplementId);
  if (!item) return fail('unknownSupplement', 'supplementId');
  const date = o?.date;
  if (!isIsoDate(date)) return fail('badDate', 'date');
  if (date > today) return fail('futureDate', 'date');
  if (date < addDays(today, -LOG_WINDOW_DAYS)) return fail('tooOld', 'date');
  if (!isActiveOn(item, date)) return fail('stopped', 'date');
  return {
    ok: true,
    value:
      status === null
        ? { kind: 'clear', supplementId: item.id, date }
        : { kind: 'upsert', supplementId: item.id, date, status },
  };
}

/** The single active item whose name key equals the key of `name`, else null. */
export function matchByName(items: readonly Supplement[], name: string): Supplement | null {
  const key = supplementKey(name);
  if (key === '') return null;
  const hits = items.filter((s) => s.stoppedOn === null && supplementKey(s.spec.name) === key);
  return hits.length === 1 ? (hits[0] ?? null) : null;
}
