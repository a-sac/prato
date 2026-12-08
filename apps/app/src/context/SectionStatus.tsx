import { Notice } from '@/components/notice';
import { Button } from '@/components/form';
import { t } from '@/i18n';
import { useId } from 'react';
import type { Ref } from 'react';
import type { WriteNotice } from './query';

/** An undo offer (029f AC3): shown in place of "Guardado."; the button sits outside the live region. */
export interface SectionUndo {
  text: string;
  onUndo: () => void;
}

/**
 * The section's persistent live regions (AC5, AC6): saving / saved / warning in a polite status,
 * errors in an alert. Both stay mounted so screen readers announce changes.
 */
export function SectionStatus({
  notice,
  error,
  sticky = false,
  undo,
  undoRef,
}: {
  notice: WriteNotice;
  /** A section-level validation message (not a write outcome); shown in the alert region. */
  error?: string | null;
  sticky?: boolean;
  undo?: SectionUndo | null | undefined;
  /** Where the "Desfazer" button's ref goes, so the section can move focus to it. */
  undoRef?: Ref<HTMLButtonElement>;
}) {
  const undoTextId = useId();
  const failed = notice.kind === 'failed' ? notice : null;
  const polite =
    notice.kind === 'saving'
      ? ({ tone: 'info', text: t('screens.routine.status.saving') } as const)
      : notice.kind === 'saved'
        ? ({
            tone: 'success',
            text: undo ? (
              <span id={undoTextId}>{undo.text}</span>
            ) : (
              t('screens.routine.status.saved')
            ),
          } as const)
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
      <Notice tone="danger">
        {failed && failed.tone !== 'warning' ? t(failed.key) : (error ?? null)}
      </Notice>
      {undo && notice.kind === 'saved' ? (
        <Button
          ref={undoRef}
          className="mt-2 border border-line bg-surface text-ink"
          aria-describedby={undoTextId}
          onClick={undo.onUndo}
        >
          {t('screens.routine.undo')}
        </Button>
      ) : null}
    </div>
  );
}
