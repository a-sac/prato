import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { WriteNotice } from './query';

/**
 * The section's persistent live regions (AC5, AC6): saving / saved / warning in a polite status,
 * errors in an alert. Both stay mounted so screen readers announce changes.
 */
export function SectionStatus({
  notice,
  sticky = false,
}: {
  notice: WriteNotice;
  sticky?: boolean;
}) {
  const failed = notice.kind === 'failed' ? notice : null;
  const polite =
    notice.kind === 'saving'
      ? ({ tone: 'info', text: t('screens.routine.status.saving') } as const)
      : notice.kind === 'saved'
        ? ({ tone: 'success', text: t('screens.routine.status.saved') } as const)
        : failed?.tone === 'warning'
          ? ({ tone: 'warning', text: t(failed.key) } as const)
          : null;
  return (
    <div
      className={
        sticky ? 'sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-10' : undefined
      }
    >
      <Notice tone={polite?.tone ?? 'info'}>{polite?.text}</Notice>
      <Notice tone="danger">{failed && failed.tone !== 'warning' ? t(failed.key) : null}</Notice>
    </div>
  );
}
