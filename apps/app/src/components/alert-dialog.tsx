/**
 * Alert dialog (shadcn AlertDialog shape) on React Aria (ADR-057; first React Aria component,
 * spec 012e AC13). For destructive actions that cannot be undone (DR-31): the safe choice has
 * the initial focus, Escape keeps things as they were, a tap outside does nothing, and focus
 * returns to the trigger. Labels name the outcome, never "Sim/Não".
 *
 * Import it lazily (`React.lazy`): React Aria is ~31 kB gzip and must stay out of the entry chunk.
 */
import { useId } from 'react';
import {
  Button as AriaButton,
  Dialog,
  DialogTrigger,
  Heading,
  Modal,
  ModalOverlay,
} from 'react-aria-components';
import { cn } from '@/lib/utils';
import { neutralButtonClass, primaryButtonClass } from './button-classes';

export function AlertDialog({
  triggerLabel,
  triggerAriaLabel,
  triggerClassName,
  title,
  description,
  cancelLabel,
  actionLabel,
  onAction,
}: {
  triggerLabel: string;
  /** Accessible name that extends the visible label (label-in-name), e.g. with the item name. */
  triggerAriaLabel?: string;
  triggerClassName?: string;
  title: string;
  description: string;
  /** The safe choice; it has the initial focus. */
  cancelLabel: string;
  /** The irreversible outcome. */
  actionLabel: string;
  onAction: () => void;
}) {
  const descriptionId = useId();
  return (
    <DialogTrigger>
      <AriaButton
        {...(triggerAriaLabel ? { 'aria-label': triggerAriaLabel } : {})}
        className={cn(neutralButtonClass, triggerClassName)}
      >
        {triggerLabel}
      </AriaButton>
      <ModalOverlay
        isDismissable={false}
        className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
      >
        <Modal className="w-full max-w-sm rounded-card bg-surface p-4 text-ink shadow-soft">
          <Dialog
            role="alertdialog"
            aria-describedby={descriptionId}
            className="flex flex-col gap-3 outline-none"
          >
            {({ close }) => (
              <>
                <Heading slot="title" className="text-xl">
                  {title}
                </Heading>
                <p id={descriptionId}>{description}</p>
                <div className="mt-2 flex flex-col gap-3">
                  {/* eslint-disable-next-line jsx-a11y/no-autofocus -- DR-31: the safe choice gets the initial focus inside the dialog */}
                  <AriaButton autoFocus className={neutralButtonClass} onPress={close}>
                    {cancelLabel}
                  </AriaButton>
                  <AriaButton
                    className={primaryButtonClass}
                    onPress={() => {
                      close();
                      onAction();
                    }}
                  >
                    {actionLabel}
                  </AriaButton>
                </div>
              </>
            )}
          </Dialog>
        </Modal>
      </ModalOverlay>
    </DialogTrigger>
  );
}
