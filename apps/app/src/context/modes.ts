/** Pure helpers for "Férias e ausências" (spec 029f). No React, no clock. */
import { applyHouseholdOps } from '@prato/domain';
import type {
  ContextIssueCode,
  HouseholdContext,
  HouseholdMode,
  HouseholdOp,
  Issue,
  IsoDate,
} from '@prato/domain';
import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';
import { ISSUE_MESSAGE } from './errors';
import { formatLongDate } from './week';

export const MODE_LABEL: Record<HouseholdMode['kind'], MessageKey> = {
  holiday: 'screens.routine.away.kind.holiday',
  away: 'screens.routine.away.kind.away',
};

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Modes that have not ended (`to >= today`), by `from` then `id`. */
export function upcomingModes(
  modes: readonly HouseholdMode[],
  today: IsoDate,
): readonly HouseholdMode[] {
  return modes.filter((m) => m.to >= today).sort((a, b) => cmp(a.from, b.from) || cmp(a.id, b.id));
}

/** "23 de dezembro", or "23 de dezembro de 2026" with the year. */
export function formatDay(date: IsoDate, withYear: boolean): string {
  const day = formatLongDate(date);
  return withYear ? t('screens.routine.away.dayYear', { dia: day, ano: date.slice(0, 4) }) : day;
}

/** One date, or "De {de} a {ate}"; the year shows on both ends when either is not this year. */
export function formatPeriod(from: IsoDate, to: IsoDate, today: IsoDate): string {
  const year = today.slice(0, 4);
  const withYear = from.slice(0, 4) !== year || to.slice(0, 4) !== year;
  if (from === to) return formatDay(from, withYear);
  return t('screens.routine.away.period', {
    de: formatDay(from, withYear),
    ate: formatDay(to, withYear),
  });
}

/** "Férias, 23 de dezembro" (the entry as named in buttons and the undo text). */
export function modeEntry(mode: HouseholdMode, today: IsoDate): string {
  return t('screens.routine.away.entry', {
    tipo: t(MODE_LABEL[mode.kind]),
    periodo: formatPeriod(mode.from, mode.to, today),
  });
}

export function modeOp(
  draft: { kind: HouseholdMode['kind']; from: string; to: string },
  id: string,
): HouseholdOp {
  return {
    op: 'putMode',
    mode: { id, kind: draft.kind, from: draft.from, to: draft.to },
  };
}

/** A client-minted id: matches the domain's `/^[A-Za-z0-9_-]{1,64}$/`. */
export function newEntryId(): string {
  return crypto.randomUUID();
}

export interface ModeFormErrors {
  from?: MessageKey;
  to?: MessageKey;
  section?: MessageKey;
}

/** A trial `applyHouseholdOps` over the displayed document; no client copy of the rules. */
export function modeFormErrors(context: HouseholdContext, op: HouseholdOp): ModeFormErrors {
  const trial = applyHouseholdOps(context, [op], {
    memberIds: Object.keys(context.pattern),
    newId: () => 'trial',
  });
  return trial.ok ? {} : rangeFormErrors(trial.issues ?? []);
}

/** Maps a trial's issues to the "from"/"to" fields or the section (029f AC5, 029g). */
export function rangeFormErrors(issues: readonly Issue<ContextIssueCode>[]): ModeFormErrors {
  const out: ModeFormErrors = {};
  for (const issue of issues) {
    const field = issue.path.split('.').pop();
    const key =
      issue.code === 'badDate' ? 'screens.routine.away.dateMissing' : ISSUE_MESSAGE[issue.code];
    if (field === 'from') out.from ??= key;
    else if (field === 'to') out.to ??= key;
    else out.section ??= key;
  }
  if (!out.from && !out.to && !out.section) out.section = ISSUE_MESSAGE.badShape;
  return out;
}
