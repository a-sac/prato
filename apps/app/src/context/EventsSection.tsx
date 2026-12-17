import { localIsoDate, nextOccurrence } from '@prato/domain';
import type { Meal, RecurringEvent } from '@prato/domain';
import { Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { ChoiceChip } from '@/components/choice-chip';
import { Button, FieldGroup, SelectField, TextField } from '@/components/form';
import type { HouseholdMember } from '@/household/api';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { formatMinutes } from '@/recipes/format';
import type { StoredContext } from './api';
import {
  EVENT_FIELDS,
  MEAL_TITLE,
  eventDate,
  eventDetail,
  eventEntry,
  eventFormErrors,
  eventOp,
  eventWhen,
  upcomingEvents,
} from './events';
import type { EventDraft, EventFormErrors } from './events';
import { newEntryId } from './modes';
import { patternMembers } from './PatternSection';
import { useHouseholdContextWrite } from './query';
import { minutesOptions } from './rhythm';
import { SectionStatus } from './SectionStatus';
import { BUSY_MINUTES } from './week';

type Focus = 'undo' | 'add' | { remove: string } | { field: string } | null;

/** Eu → Rotina da casa → Eventos que se repetem (spec 029h). Shared logistics only (ADR-016). */
export function EventsSection({
  stored,
  members,
}: {
  stored: StoredContext;
  members: readonly HouseholdMember[];
}) {
  const { context, write, notice, saving } = useHouseholdContextWrite('events', stored);
  const today = localIsoDate(useNowMs(), 'Europe/Lisbon');
  const shown = patternMembers(members, stored);
  const names = new Map(shown.map((m) => [m.id, m.displayName]));
  const self = shown.find((m) => m.isSelf) ?? shown[0];
  const events = upcomingEvents(context.events, today);

  const blank = (): EventDraft => ({
    label: '',
    anchor: today,
    every: 1,
    until: '',
    meal: 'dinner',
    members: self ? [self.id] : [],
    effect: 'out',
    minutes: BUSY_MINUTES,
  });
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<EventDraft>(blank);
  const [errors, setErrors] = useState<EventFormErrors>({});
  const [sectionIssue, setSectionIssue] = useState<MessageKey | null>(null);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [removed, setRemoved] = useState<RecurringEvent | null>(null);
  const [focusNext, setFocusNext] = useState<Focus>(null);

  const rootRef = useRef<HTMLElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const formId = 'rotina-eventos-form';

  useEffect(() => {
    if (focusNext === null) return;
    let el: HTMLElement | null | undefined;
    if (focusNext === 'undo') el = undoRef.current;
    else if (focusNext === 'add') el = addRef.current;
    else if ('remove' in focusNext)
      el = rootRef.current?.querySelector<HTMLElement>(`[data-remove="${focusNext.remove}"]`);
    else el = rootRef.current?.querySelector<HTMLElement>(`[data-field="${focusNext.field}"]`);
    if (el) {
      el.focus();
      setFocusNext(null);
    }
  }, [focusNext, errors, removed, context]);

  const patch = (p: Partial<EventDraft>) => {
    setDraft((d) => ({ ...d, ...p }));
  };

  function reset() {
    setDraft(blank());
    setErrors({});
    setEntryId(null);
  }

  function cancel() {
    setOpen(false);
    reset();
    setFocusNext('add');
  }

  function submit(e: SyntheticEvent) {
    e.preventDefault();
    if (saving || entryId === null) return;
    const op = eventOp(draft, entryId);
    const found = eventFormErrors(context, op);
    const { section, ...fieldErrors } = found;
    setErrors(fieldErrors);
    setSectionIssue(section ?? null);
    const first = EVENT_FIELDS.find((f) => found[f]);
    if (first) {
      setFocusNext({ field: first });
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
  function remove(event: RecurringEvent) {
    if (saving) return;
    setSectionIssue(null);
    setRemoved(null);
    write([{ op: 'removeEvent', id: event.id }], {
      onSaved: () => {
        setRemoved(event);
        setFocusNext('undo');
      },
    });
  }

  function undo(event: RecurringEvent) {
    if (saving) return;
    setSectionIssue(null);
    setRemoved(null);
    write([{ op: 'putEvent', event }], {
      onSaved: () => {
        setFocusNext({ remove: event.id });
      },
    });
  }

  const minutes = minutesOptions(draft.minutes);
  const err = (k: MessageKey | undefined) => (k ? t(k) : undefined);

  return (
    <section ref={rootRef} aria-labelledby="rotina-eventos" className="flex flex-col gap-3">
      <h2 id="rotina-eventos" className="text-xl">
        {t('screens.routine.events.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Users aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.shared')}
      </p>
      <p className="text-ink-muted">{t('screens.routine.events.hint')}</p>
      {events.length === 0 ? (
        <p>{t('screens.routine.events.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {events.map((ev) => {
            const next = nextOccurrence(ev, today);
            return (
              <li
                key={ev.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-line px-3 py-2"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-semibold [overflow-wrap:anywhere]">{ev.label}</span>
                  <span>{eventWhen(ev)}</span>
                  <span className="text-sm text-ink-muted">{eventDetail(ev, names)}</span>
                  {next ? (
                    <span className="text-sm text-ink-muted">
                      {t('screens.routine.events.next', { data: eventDate(next, today) })}
                    </span>
                  ) : null}
                  {ev.until ? (
                    <span className="text-sm text-ink-muted">
                      {t('screens.routine.events.ends', { data: eventDate(ev.until, today) })}
                    </span>
                  ) : null}
                </span>
                <Button
                  data-remove={ev.id}
                  aria-disabled={saving || undefined}
                  className="border border-line bg-surface text-ink"
                  aria-label={t('screens.routine.removeName', { entrada: eventEntry(ev) })}
                  onClick={() => {
                    remove(ev);
                  }}
                >
                  {t('screens.routine.remove')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <Button
        ref={addRef}
        className="self-start border border-line bg-surface text-ink"
        aria-expanded={open}
        aria-controls={formId}
        onClick={() => {
          if (open) cancel();
          else {
            setEntryId(newEntryId());
            setOpen(true);
          }
        }}
      >
        {t('screens.routine.events.add')}
      </Button>
      {open ? (
        <form
          id={formId}
          aria-label={t('screens.routine.events.add')}
          noValidate
          onSubmit={submit}
          className="flex flex-col gap-4"
        >
          <TextField
            data-field="label"
            label={t('screens.routine.events.name')}
            hint={t('screens.routine.events.nameHint')}
            maxLength={60}
            value={draft.label}
            error={err(errors.label)}
            onChange={(e) => {
              patch({ label: e.target.value });
            }}
          />
          <TextField
            data-field="anchor"
            type="date"
            label={t('screens.routine.events.first')}
            hint={t('screens.routine.events.firstHint')}
            value={draft.anchor}
            error={err(errors.anchor)}
            onChange={(e) => {
              const v = e.target.value;
              patch({
                anchor: v,
                ...(v !== '' && draft.until !== '' && draft.until < v ? { until: v } : {}),
              });
            }}
          />
          <FieldGroup legend={t('screens.routine.events.everyLegend')}>
            <div className="flex flex-wrap gap-2">
              {([1, 2] as const).map((n) => (
                <ChoiceChip
                  key={n}
                  type="radio"
                  name="rotina-eventos-cada"
                  label={t(
                    n === 1 ? 'screens.routine.events.every1' : 'screens.routine.events.every2',
                  )}
                  checked={draft.every === n}
                  onChange={() => {
                    patch({ every: n });
                  }}
                />
              ))}
            </div>
          </FieldGroup>
          <TextField
            data-field="until"
            type="date"
            label={t('screens.routine.events.until')}
            hint={t('screens.routine.events.untilHint')}
            value={draft.until}
            min={draft.anchor}
            error={err(errors.until)}
            onChange={(e) => {
              patch({ until: e.target.value });
            }}
          />
          <FieldGroup legend={t('screens.routine.events.mealLegend')}>
            <div className="flex flex-wrap gap-2">
              {(['lunch', 'dinner'] as const satisfies readonly Meal[]).map((m) => (
                <ChoiceChip
                  key={m}
                  type="radio"
                  name="rotina-eventos-refeicao"
                  label={t(MEAL_TITLE[m])}
                  checked={draft.meal === m}
                  onChange={() => {
                    patch({ meal: m });
                  }}
                />
              ))}
            </div>
          </FieldGroup>
          {shown.length > 1 ? (
            <FieldGroup legend={t('screens.routine.events.whoLegend')} error={err(errors.members)}>
              <div className="flex flex-wrap gap-2">
                {shown.map((m, i) => (
                  <ChoiceChip
                    key={m.id}
                    type="checkbox"
                    data-field={i === 0 ? 'members' : undefined}
                    label={
                      m.isSelf
                        ? t('screens.routine.pattern.self', { nome: m.displayName })
                        : m.displayName
                    }
                    checked={draft.members.includes(m.id)}
                    onChange={(e) => {
                      patch({
                        members: e.target.checked
                          ? [...draft.members, m.id]
                          : draft.members.filter((x) => x !== m.id),
                      });
                    }}
                  />
                ))}
              </div>
            </FieldGroup>
          ) : null}
          <FieldGroup legend={t('screens.routine.events.effectLegend')}>
            <div className="flex flex-wrap gap-2">
              {(['out', 'busy'] as const).map((k) => (
                <ChoiceChip
                  key={k}
                  type="radio"
                  name="rotina-eventos-efeito"
                  label={t(
                    k === 'out'
                      ? 'screens.routine.events.effectOut'
                      : 'screens.routine.events.effectBusy',
                  )}
                  checked={draft.effect === k}
                  onChange={() => {
                    patch({ effect: k });
                  }}
                />
              ))}
            </div>
          </FieldGroup>
          {draft.effect === 'busy' ? (
            <SelectField
              data-field="minutes"
              label={t('screens.routine.events.minutes')}
              value={draft.minutes}
              error={err(errors.minutes)}
              onChange={(e) => {
                patch({ minutes: Number(e.target.value) });
              }}
            >
              {minutes.map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? t('screens.routine.cooking.noTime') : formatMinutes(m)}
                </option>
              ))}
            </SelectField>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" aria-disabled={saving || undefined}>
              {t('screens.routine.events.submit')}
            </Button>
            <Button className="border border-line bg-surface text-ink" onClick={cancel}>
              {t('screens.routine.events.cancel')}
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
                text: t('screens.routine.removed', { entrada: eventEntry(removed) }),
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
