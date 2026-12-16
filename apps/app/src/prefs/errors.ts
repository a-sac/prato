import type { NoticeTone } from '@/components/notice';
import type { MessageKey } from '@/i18n';
import type { PrefsHttpError } from './api';

export interface PrefsFailure {
  tone: NoticeTone;
  key: MessageKey;
}

export const PREFS_OFFLINE: PrefsFailure = { tone: 'warning', key: 'screens.prefs.status.offline' };

/**
 * What to tell the person about a failed write. Pure and total; never a raw server code. A lost
 * response or a 5xx may have been applied, so it says the outcome is unconfirmed (028, 012f).
 */
export function prefsWriteFailure(error: PrefsHttpError | 'network'): PrefsFailure {
  if (error === 'network') return { tone: 'warning', key: 'screens.prefs.status.unconfirmed' };
  if (error.status === 409 && error.code === 'PREFS_CONFLICT')
    return { tone: 'danger', key: 'screens.prefs.status.conflict' };
  if (error.status >= 500 || error.status === 200)
    return { tone: 'warning', key: 'screens.prefs.status.unconfirmed' };
  return { tone: 'danger', key: 'screens.prefs.status.failed' };
}
