import { lazy, Suspense } from 'react';

// React Aria stays out of the entry chunk (ADR-063).
const AlertDialog = lazy(() =>
  import('@/components/alert-dialog').then((m) => ({ default: m.AlertDialog })),
);

/** "Remover" for an item of the draft: the dialog's safe choice (cancel) has the focus (DR-31). */
export function RemoveItem({
  trigger,
  title,
  body,
  confirm,
  cancel,
  disabled,
  onRemove,
}: {
  trigger: string;
  title: string;
  body: string;
  confirm: string;
  cancel: string;
  /** Offline or saving: the dialog is not offered. */
  disabled: boolean;
  onRemove: () => void;
}) {
  if (disabled) return null;
  return (
    <Suspense fallback={null}>
      <AlertDialog
        triggerLabel={trigger}
        triggerClassName="w-full"
        title={title}
        description={body}
        cancelLabel={cancel}
        actionLabel={confirm}
        onAction={onRemove}
      />
    </Suspense>
  );
}
