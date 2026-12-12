import { localIsoDate } from '@prato/domain';
import type { HouseholdMode } from '@prato/domain';
import { Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { ChoiceChip } from '@/components/choice-chip';
import { Button, FieldGroup, TextField } from '@/components/form';
import { t } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import type { StoredContext } from './api';
import {
  MODE_LABEL,
  formatPeriod,
  modeEntry,
  modeFormErrors,
  modeOp,
  newEntryId,
  upcomingModes,
} from './modes';
import type { ModeFormErrors } from './modes';
import type { MessageKey } from '@/i18n';
import { useHouseholdContextWrite } from './query';
import { SectionStatus } from './SectionStatus';

/** Eu → Rotina da casa → Férias e ausências (spec 029f). Shared logistics only (ADR-016). */
export function ModesSection({ stored }: { stored: StoredContext }) {
  const { context, write, notice, saving } = useHouseholdContextWrite('away', stored);
  const today = localIsoDate(useNowMs(), 'Europe/Lisbon');
  const modes = upcomingModes(context.modes, today);

  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<HouseholdMode['kind']>('holiday');
  const [from, setFrom] = useState<string>(today);
  const [to, setTo] = useState<string>(today);
  const [errors, setErrors] = useState<ModeFormErrors>({});
  const [sectionIssue, setSectionIssue] = useState<MessageKey | null>(null);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [removed, setRemoved] = useState<HouseholdMode | null>(null);

  const rootRef = useRef<HTMLElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const fromRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const [focusNext, setFocusNext] = useState<'undo' | 'add' | { remove: string } | 'error' | null>(
    null,
  );
  const formId = 'rotina-ferias-form';

  useEffect(() => {
    if (focusNext === null) return;
    let el: HTMLElement | null | undefined;
    if (focusNext === 'undo') el = undoRef.current;
    else if (focusNext === 'add') el = addRef.current;
    else if (focusNext === 'error') el = errors.from ? fromRef.current : toRef.current;
    else el = rootRef.current?.querySelector<HTMLElement>(`[data-remove="${focusNext.remove}"]`);
    if (el) {
      el.focus();
      setFocusNext(null);
    }
  }, [focusNext, errors, removed, context]);

  function reset() {
    setKind('holiday');
    setFrom(today);
    setTo(today);
    setErrors({});
    setEntryId(null);
  }

  function openForm() {
    setEntryId(newEntryId());
    setOpen(true);
  }

  function cancel() {
    setOpen(false);
    reset();
    setFocusNext('add');
  }

  function submit(e: SyntheticEvent) {
    e.preventDefault();
    if (saving || entryId === null) return;
    const op = modeOp({ kind, from, to }, entryId);
    const found = modeFormErrors(context, op);
    const { section, ...fieldErrors } = found;
    setErrors(fieldErrors);
    setSectionIssue(section ?? null);
    if (found.from ?? found.to) {
      setFocusNext('error');
      return;
    }
    if (section) return;
    setRemoved(null);
    write([op], {
      onSaved: () => {
        setOpen(false);
        reset();
        setFocusNext('add');
      },
    });
  }

  // One write at a time per section: a second `mutate` would detach the first call's `onSaved`.
  function remove(mode: HouseholdMode) {
    if (saving) return;
    setSectionIssue(null);
    setRemoved(null);
    write([{ op: 'removeMode', id: mode.id }], {
      onSaved: () => {
        setRemoved(mode);
        setFocusNext('undo');
      },
    });
  }

  function undo(mode: HouseholdMode) {
    if (saving) return;
    setSectionIssue(null);
    setRemoved(null);
    write([{ op: 'putMode', mode }], {
      onSaved: () => {
        setFocusNext({ remove: mode.id });
      },
    });
  }

  return (
    <section ref={rootRef} aria-labelledby="rotina-ferias" className="flex flex-col gap-3">
      <h2 id="rotina-ferias" className="text-xl">
        {t('screens.routine.away.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Users aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.shared')}
      </p>
      <p className="text-ink-muted">{t('screens.routine.away.hint')}</p>
      {modes.length === 0 ? (
        <p>{t('screens.routine.away.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {modes.map((m) => (
            <li
              key={m.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-line px-3 py-2"
            >
              <span>
                <strong>{t(MODE_LABEL[m.kind])}</strong>
                {`, ${formatPeriod(m.from, m.to, today)}`}
              </span>
              <Button
                data-remove={m.id}
                aria-disabled={saving || undefined}
                className="border border-line bg-surface text-ink"
                aria-label={t('screens.routine.removeName', { entrada: modeEntry(m, today) })}
                onClick={() => {
                  remove(m);
                }}
              >
                {t('screens.routine.remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        ref={addRef}
        className="self-start border border-line bg-surface text-ink"
        aria-expanded={open}
        aria-controls={formId}
        onClick={() => {
          if (open) cancel();
          else openForm();
        }}
      >
        {t('screens.routine.away.add')}
      </Button>
      {open ? (
        <form
          id={formId}
          aria-label={t('screens.routine.away.add')}
          noValidate
          onSubmit={submit}
          className="flex flex-col gap-4"
        >
          <FieldGroup
            legend={t('screens.routine.away.kindLegend')}
            hint={t('screens.routine.away.kindHint')}
          >
            <div className="flex flex-wrap gap-2">
              {(['holiday', 'away'] as const).map((k) => (
                <ChoiceChip
                  key={k}
                  type="radio"
                  name="rotina-ferias-tipo"
                  label={t(MODE_LABEL[k])}
                  checked={kind === k}
                  onChange={() => {
                    setKind(k);
                  }}
                />
              ))}
            </div>
          </FieldGroup>
          <TextField
            ref={fromRef}
            type="date"
            label={t('screens.routine.away.first')}
            value={from}
            error={errors.from ? t(errors.from) : undefined}
            onChange={(e) => {
              const v = e.target.value;
              setFrom(v);
              if (v !== '' && v > to) setTo(v);
            }}
          />
          <TextField
            ref={toRef}
            type="date"
            label={t('screens.routine.away.last')}
            hint={t('screens.routine.away.lastHint')}
            value={to}
            min={from}
            error={errors.to ? t(errors.to) : undefined}
            onChange={(e) => {
              setTo(e.target.value);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" aria-disabled={saving || undefined}>
              {t('screens.routine.away.submit')}
            </Button>
            <Button className="border border-line bg-surface text-ink" onClick={cancel}>
              {t('screens.routine.away.cancel')}
            </Button>
          </div>
        </form>
      ) : null}
      <SectionStatus
        notice={notice}
        error={sectionIssue ? t(sectionIssue) : null}
        undoRef={undoRef}
        undo={
          removed
            ? {
                text: t('screens.routine.removed', {
                  entrada: modeEntry(removed, today),
                }),
                onUndo: () => {
                  undo(removed);
                },
              }
            : null
        }
      />
    </section>
  );
}
