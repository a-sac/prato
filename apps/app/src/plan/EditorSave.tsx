import { useId } from 'react';
import { Button } from '@/components/form';
import { t } from '@/i18n';

/** The editor's submit button: `aria-disabled` (still focusable) while saving or offline. */
export function EditorSave({ pending, offline }: { pending: boolean; offline: boolean }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="submit"
        aria-disabled={pending || offline ? true : undefined}
        aria-describedby={offline ? id : undefined}
        onClick={(e) => {
          if (pending || offline) e.preventDefault();
        }}
      >
        {pending ? t('screens.plan.editor.saving') : t('screens.plan.editor.save')}
      </Button>
      {offline ? (
        <p id={id} className="text-sm text-ink-muted">
          {t('screens.plan.editor.offline')}
        </p>
      ) : null}
    </div>
  );
}
