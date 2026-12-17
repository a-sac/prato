/**
 * "Trocar prato" sheet (spec 033d, DR-32): a short contextual task with a visible close button.
 * Lists only the server's options for one meal (each already valid for the whole household week).
 * Picking one keeps the sheet open until the server answers: a swap closes it (the meal then
 * offers "Desfazer", DR-30); a refusal stays here with its message and fresh options, so the
 * person can "Escolhe outra". React Aria: import lazily (ADR-063).
 */
import { useEffect, useRef, useState } from 'react';
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { neutralButtonClass } from '@/components/button-classes';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { cn } from '@/lib/utils';
import type { OptionsResult, SwapOption } from './api.ts';

export interface SwapRequest {
  key: string;
  /** "Trocar {meal} de {day}": names the meal being swapped. */
  label: string;
  /** Explanations shown above the options (032d): leftovers that follow, or a fresh cook. */
  notes?: MessageKey[];
}

type State = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; options: SwapOption[] };

/** What a pick came to: swapped (the sheet closes) or refused with a message (it stays open). */
export type PickOutcome =
  { ok: true } | { ok: false; message: MessageKey; tone: 'warning' | 'danger' };

export function SwapSheet({
  request,
  load,
  onPick,
  onClose,
}: {
  request: SwapRequest;
  load: (key: string) => Promise<OptionsResult>;
  onPick: (option: SwapOption) => Promise<PickOutcome>;
  onClose: () => void;
}) {
  // The parent mounts one sheet per request (`key`), so the first state is always "loading".
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [picking, setPicking] = useState(false);
  const [refusal, setRefusal] = useState<Extract<PickOutcome, { ok: false }> | null>(null);
  const [round, setRound] = useState(0);
  const refusalRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    void load(request.key).then((r) => {
      if (live) setState(r.ok ? { kind: 'ready', options: r.options } : { kind: 'failed' });
    });
    return () => {
      live = false;
    };
  }, [load, request.key, round]);
  useEffect(() => {
    // The picked option may be gone from the fresh list: keep focus in the sheet, on the message.
    if (refusal) refusalRef.current?.focus();
  }, [refusal]);

  async function choose(option: SwapOption, close: () => void) {
    if (picking) return;
    setPicking(true);
    setRefusal(null);
    const outcome = await onPick(option);
    setPicking(false);
    if (outcome.ok) {
      close();
      return;
    }
    setRefusal(outcome);
    setState({ kind: 'loading' });
    setRound((n) => n + 1);
  }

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
              {request.notes?.map((n) => (
                <p key={n} className="text-sm text-ink-muted">
                  {t(n)}
                </p>
              ))}
              {refusal ? (
                <div ref={refusalRef} tabIndex={-1} role="alert" className="outline-none">
                  <NoticeBox tone={refusal.tone}>{t(refusal.message)}</NoticeBox>
                </div>
              ) : null}
              <div role="status" aria-live="polite">
                {picking ? <p>{t('screens.week.swap.swapping')}</p> : null}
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
                        aria-disabled={picking}
                        onPress={() => {
                          void choose(o, close);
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
