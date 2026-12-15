/**
 * "Convidados" sheet (spec 036c): counts of adult and child guests, each adult's portion and an
 * optional note the whole household sees. Validation runs on submit (DR-24); the sheet closes only
 * once the server accepted the write, and a refusal stays here with its message. React Aria:
 * import lazily (ADR-063).
 */
import { PREF_SCALES } from '@prato/domain';
import { useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { neutralButtonClass } from '@/components/button-classes';
import { Button, SelectField, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { PORTION_LABEL } from '@/me/portion';
import type { WeekGuests } from './api.ts';

export interface GuestRequest {
  key: string;
  date: string;
  meal: 'lunch' | 'dinner';
  /** "Convidados no {meal} de {day}". */
  label: string;
  /** "{Meal} de {day}" under the title. */
  subtitle: string;
}

export type GuestInput = Omit<WeekGuests, 'date' | 'meal'>;
export type GuestOutcome =
  { ok: true } | { ok: false; message: MessageKey; tone: 'warning' | 'danger' };

const COUNTS = Array.from({ length: 11 }, (_, i) => i);
const MAX = 10;

export function GuestSheet({
  request,
  existing,
  online,
  onSave,
  onClose,
}: {
  request: GuestRequest;
  existing: GuestInput | null;
  online: boolean;
  onSave: (input: GuestInput | null) => Promise<GuestOutcome>;
  onClose: () => void;
}) {
  const [adults, setAdults] = useState(existing?.adults ?? 1);
  const [children, setChildren] = useState(existing?.children ?? 0);
  const [scale, setScale] = useState(existing?.scale ?? 1);
  const [label, setLabel] = useState(existing?.label ?? '');
  const [error, setError] = useState<MessageKey | null>(null);
  const [refusal, setRefusal] = useState<Extract<GuestOutcome, { ok: false }> | null>(null);
  const [saving, setSaving] = useState(false);
  const adultsRef = useRef<HTMLSelectElement>(null);

  async function send(input: GuestInput | null, close: () => void) {
    if (saving || !online) return;
    setSaving(true);
    setRefusal(null);
    const outcome = await onSave(input);
    setSaving(false);
    if (outcome.ok) close();
    else setRefusal(outcome);
  }

  function submit(e: SyntheticEvent, close: () => void) {
    e.preventDefault();
    const sum = adults + children;
    if (sum === 0 && existing === null) {
      setError('screens.week.guests.none');
      adultsRef.current?.focus();
      return;
    }
    if (sum > MAX) {
      setError('screens.week.guests.tooMany');
      adultsRef.current?.focus();
      return;
    }
    setError(null);
    const trimmed = label.trim();
    // A sum of 0 with guests stored means "remove" (the server reads it the same way).
    void send(
      sum === 0 ? null : { adults, children, scale, label: trimmed === '' ? null : trimmed },
      close,
    );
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
        <Dialog aria-describedby="convidados-refeicao" className="flex flex-col gap-3 outline-none">
          {({ close }) => (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="flex flex-col">
                  <Heading slot="title" className="text-xl">
                    {t('screens.week.guests.title')}
                  </Heading>
                  <p
                    id="convidados-refeicao"
                    className="text-sm text-ink-muted first-letter:uppercase"
                  >
                    {request.subtitle}
                  </p>
                </div>
                <AriaButton className={neutralButtonClass} onPress={close}>
                  {t('screens.week.guests.close')}
                </AriaButton>
              </div>
              <form
                noValidate
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  submit(e, close);
                }}
              >
                <SelectField
                  ref={adultsRef}
                  label={t('screens.week.guests.adults')}
                  value={adults}
                  error={error ? t(error) : undefined}
                  onChange={(e) => {
                    setAdults(Number(e.target.value));
                  }}
                >
                  {COUNTS.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  label={t('screens.week.guests.children')}
                  hint={t('screens.week.guests.childrenHint')}
                  value={children}
                  onChange={(e) => {
                    setChildren(Number(e.target.value));
                  }}
                >
                  {COUNTS.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  label={t('screens.week.guests.portion')}
                  hint={t('screens.week.guests.portionHint')}
                  value={scale}
                  onChange={(e) => {
                    setScale(Number(e.target.value));
                  }}
                >
                  {PREF_SCALES.map((s) => (
                    <option key={s} value={s}>
                      {t(PORTION_LABEL[String(s)] ?? 'screens.me.portion.options.one')}
                    </option>
                  ))}
                </SelectField>
                <TextField
                  label={t('screens.week.guests.note')}
                  hint={t('screens.week.guests.noteHint')}
                  maxLength={40}
                  autoComplete="off"
                  value={label}
                  onChange={(e) => {
                    setLabel(e.target.value);
                  }}
                />
                <Notice tone="warning">
                  {!online ? t('screens.week.guests.needsConnection') : null}
                </Notice>
                <Notice tone={refusal?.tone ?? 'danger'}>
                  {refusal ? t(refusal.message) : null}
                </Notice>
                <div role="status" aria-live="polite">
                  {saving ? <p>{t('screens.week.guests.saving')}</p> : null}
                </div>
                <Button type="submit" aria-disabled={saving || !online}>
                  {t('screens.week.guests.save')}
                </Button>
                {existing ? (
                  <AriaButton
                    className={neutralButtonClass}
                    aria-disabled={saving || !online}
                    onPress={() => {
                      void send(null, close);
                    }}
                  >
                    {t('screens.week.guests.remove')}
                  </AriaButton>
                ) : null}
              </form>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
