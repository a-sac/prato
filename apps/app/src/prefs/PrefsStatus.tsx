import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { PrefsNotice } from './query';

/**
 * A section's persistent live regions: saving / saved / warning in a polite status, errors in an
 * alert. Both stay mounted so screen readers announce changes.
 */
export function PrefsStatus({ notice }: { notice: PrefsNotice }) {
  const failed = notice.kind === 'failed' ? notice : null;
  const polite =
    notice.kind === 'saving'
      ? ({ tone: 'info', text: t('screens.prefs.status.saving') } as const)
      : notice.kind === 'saved'
        ? ({ tone: 'success', text: t('screens.prefs.status.saved') } as const)
        : failed?.tone === 'warning'
          ? ({ tone: 'warning', text: t(failed.key) } as const)
          : null;
  return (
    <div>
      <Notice tone={polite?.tone ?? 'info'}>{polite?.text}</Notice>
      <Notice tone="danger">{failed && failed.tone !== 'warning' ? t(failed.key) : null}</Notice>
    </div>
  );
}
