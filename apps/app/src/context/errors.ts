import { CONTEXT_ISSUE_CODES } from '@prato/domain';
import type { ContextIssueCode } from '@prato/domain';
import type { MessageKey } from '@/i18n';
import type { NoticeTone } from '@/components/notice';
import type { ContextHttpError } from './api';

const OTHER: MessageKey = 'screens.routine.errors.issue.other';

/** Exhaustive: adding a domain issue code without a message fails the typecheck. */
export const ISSUE_MESSAGE: Record<ContextIssueCode, MessageKey> = {
  unknownMember: 'screens.routine.errors.issue.unknownMember',
  emptyBatchDays: 'screens.routine.errors.issue.emptyBatchDays',
  needsFreezer: 'screens.routine.errors.issue.needsFreezer',
  tooMany: 'screens.routine.errors.issue.tooMany',
  rangeOrder: 'screens.routine.errors.issue.rangeOrder',
  rangeTooLong: 'screens.routine.errors.issue.rangeTooLong',
  blank: 'screens.routine.errors.issue.blank',
  tooLong: 'screens.routine.errors.issue.tooLong',
  badDate: OTHER,
  outOfBounds: OTHER,
  badStep: OTHER,
  notFinite: OTHER,
  badShape: OTHER,
  unknownEquipment: OTHER,
  duplicateId: OTHER,
  duplicateEntry: OTHER,
  lunchboxNotLunch: OTHER,
  badId: OTHER,
  badBudget: OTHER,
  unknownStore: OTHER,
};

export const OFFLINE_FAILURE = {
  tone: 'warning',
  key: 'screens.routine.errors.offline',
} as const satisfies { tone: NoticeTone; key: MessageKey };

const known: readonly string[] = CONTEXT_ISSUE_CODES;

/** What to tell the user about a failed write (AC6). Pure and total; never a raw server code. */
export function writeFailure(error: ContextHttpError | 'network'): {
  tone: NoticeTone;
  key: MessageKey;
} {
  if (error !== 'network') {
    if (error.status === 409 && error.code === 'CONTEXT_CONFLICT') {
      return { tone: 'danger', key: 'screens.routine.errors.conflict' };
    }
    if (error.status === 400 && error.code === 'CONTEXT_INVALID') {
      const first = error.issues?.[0];
      return {
        tone: 'danger',
        key: first !== undefined && known.includes(first) ? ISSUE_MESSAGE[first] : OTHER,
      };
    }
  }
  return { tone: 'danger', key: 'screens.routine.errors.generic' };
}
