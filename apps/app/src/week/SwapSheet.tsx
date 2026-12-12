/**
 * "Trocar prato" sheet (spec 033d, DR-32): a short contextual task with a visible close button.
 * Lists only the server's options for one meal (each already valid for the whole household week);
 * picking one closes the sheet and the screen offers "Desfazer" (DR-30). React Aria: import lazily
 * (ADR-063).
 */
import { useEffect, useState } from 'react';
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { neutralButtonClass } from '@/components/button-classes';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import { cn } from '@/lib/utils';
import type { OptionsResult, SwapOption } from './api.ts';

export interface SwapRequest {
  key: string;
  /** "Trocar {meal} de {day}": names the meal being swapped. */
  label: string;
}

type State = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; options: SwapOption[] };

export function SwapSheet({
  request,
  load,
  onPick,
  onClose,
}: {
  request: SwapRequest;
  load: (key: string) => Promise<OptionsResult>;
  onPick: (option: SwapOption) => void;
  onClose: () => void;
}) {
  // The parent mounts one sheet per request (`key`), so the first state is always "loading".
  const [state, setState] = useState<State>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    void load(request.key).then((r) => {
      if (live) setState(r.ok ? { kind: 'ready', options: r.options } : { kind: 'failed' });
    });
    return () => {
      live = false;
    };
  }, [load, request.key]);

  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
    >
      <Modal className="max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-t-card bg-surface p-4 text-ink shadow-soft sm:rounded-card">
        <Dialog aria-describedby="troca-refeicao" className="flex flex-col gap-3 outline-none">
          {({ close }) => (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="flex flex-col">
                  <Heading slot="title" className="text-xl">
                    {t('screens.week.swap.title')}
                  </Heading>
                  <p id="troca-refeicao" className="text-sm text-ink-muted first-letter:uppercase">
                    {request.label}
                  </p>
                </div>
                <AriaButton className={neutralButtonClass} onPress={close}>
                  {t('screens.week.swap.close')}
                </AriaButton>
              </div>
              <div role="status" aria-live="polite">
                {state.kind === 'loading' ? <p>{t('screens.week.swap.loading')}</p> : null}
                {state.kind === 'ready' && state.options.length === 0 ? (
                  <p>{t('screens.week.swap.noOptions')}</p>
                ) : null}
              </div>
              {state.kind === 'failed' ? (
                <div role="alert">
                  <NoticeBox tone="danger">{t('screens.week.failed')}</NoticeBox>
                </div>
              ) : null}
              {state.kind === 'ready' && state.options.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {state.options.map((o) => (
                    <li key={o.id}>
                      <AriaButton
                        className={cn(neutralButtonClass, 'w-full justify-between gap-3 text-left')}
                        onPress={() => {
                          close();
                          onPick(o);
                        }}
                      >
                        <span className="[overflow-wrap:anywhere]">{o.name}</span>
                        <span className="shrink-0 text-sm font-normal text-ink-muted">
                          {t('screens.week.swap.minutes', { minutes: String(o.totalMinutes) })}
                        </span>
                      </AriaButton>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
