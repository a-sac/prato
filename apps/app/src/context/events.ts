/** Pure helpers for "Eventos que se repetem" (spec 029h). No React, no clock. */
import { applyHouseholdOps, nextOccurrence, occursOn, weekdayOf } from '@prato/domain';
import type {
  HouseholdContext,
  HouseholdOp,
  IsoDate,
  Meal,
  PersonId,
  RecurringEvent,
} from '@prato/domain';
import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';
import { ISSUE_MESSAGE } from './errors';
import { formatDay } from './modes';
import { WEEKDAY_LONG } from './weekdays';

export const MEAL_LOWER: Record<Meal, MessageKey> = {
  lunch: 'screens.routine.meal.lower.lunch',
  dinner: 'screens.routine.meal.lower.dinner',
};
export const MEAL_TITLE: Record<Meal, MessageKey> = {
  lunch: 'screens.routine.meal.lunch',
  dinner: 'screens.routine.meal.dinner',
};

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Events with no `until`, or `until >= today`; by next occurrence, then label, then id. */
export function upcomingEvents(
  events: readonly RecurringEvent[],
  today: IsoDate,
): readonly RecurringEvent[] {
  const next = (e: RecurringEvent): string => nextOccurrence(e, today) ?? '9999-12-31';
  return events
    .filter((e) => e.until === undefined || e.until >= today)
    .sort((a, b) => cmp(next(a), next(b)) || cmp(a.label, b.label) || cmp(a.id, b.id));
}

const list = new Intl.ListFormat('pt-PT', { style: 'long', type: 'conjunction' });

export function eventWhen(e: RecurringEvent): string {
  return t(e.every === 1 ? 'screens.routine.events.weekly' : 'screens.routine.events.biweekly', {
    dia: t(WEEKDAY_LONG[weekdayOf(e.anchor)]),
  });
}

export function eventEffect(e: RecurringEvent): string {
  if (e.effect === 'out') return t('screens.routine.events.outText');
  const minutes = e.minutes ?? 0;
  return minutes === 0
    ? t('screens.routine.events.busyNone')
    : t('screens.routine.events.busyUpTo', { n: String(minutes) });
}

/** "Jantar de equipa, Sexta-feira, todas as semanas": how the entry is named in buttons. */
export function eventEntry(e: RecurringEvent): string {
  return `${e.label}, ${eventWhen(e)}`;
}

/** "Jantar · Ana e Bruno · Refeição fora de casa". */
export function eventDetail(e: RecurringEvent, names: ReadonlyMap<PersonId, string>): string {
  const who = list.format(
    e.members.map((m) => names.get(m) ?? t('screens.routine.events.unknownMember')),
  );
  return t('screens.routine.events.detail', {
    refeicao: t(MEAL_TITLE[e.meal]),
    quem: who,
    efeito: eventEffect(e),
  });
}

export function eventDate(date: IsoDate, today: IsoDate): string {
  return formatDay(date, date.slice(0, 4) !== today.slice(0, 4));
}

export interface EventDraft {
  label: string;
  anchor: string;
  every: 1 | 2;
  until: string;
  meal: Meal;
  members: readonly string[];
  effect: 'out' | 'busy';
  minutes: number;
}

export function eventOp(d: EventDraft, id: string): HouseholdOp {
  const base = {
    id,
    label: d.label.trim(),
    anchor: d.anchor,
    every: d.every,
    meal: d.meal,
    members: [...d.members],
    effect: d.effect,
  };
  return {
    op: 'putEvent',
    event: {
      ...base,
      ...(d.until === '' ? {} : { until: d.until }),
      ...(d.effect === 'busy' ? { minutes: d.minutes } : {}),
    },
  };
}

export interface EventFormErrors {
  label?: MessageKey;
  anchor?: MessageKey;
  until?: MessageKey;
  members?: MessageKey;
  minutes?: MessageKey;
  section?: MessageKey;
}

/** Field names in the order they show, for the first-error focus. */
export const EVENT_FIELDS = ['label', 'anchor', 'until', 'members', 'minutes'] as const;

/** A trial `applyHouseholdOps` over the displayed document; no client copy of the rules. */
export function eventFormErrors(context: HouseholdContext, op: HouseholdOp): EventFormErrors {
  const trial = applyHouseholdOps(context, [op], {
    memberIds: Object.keys(context.pattern),
    newId: () => 'trial',
  });
  if (trial.ok) return {};
  const out: EventFormErrors = {};
  for (const issue of trial.issues ?? []) {
    const field = /(?:^|\.)(label|anchor|until|members|minutes)(?:$|[.[])/.exec(issue.path)?.[1];
    const key =
      issue.code === 'badDate'
        ? 'screens.routine.away.dateMissing'
        : issue.code === 'badShape' && field === 'label'
          ? 'screens.routine.events.badLabel'
          : field === 'members'
            ? 'screens.routine.events.membersMissing'
            : ISSUE_MESSAGE[issue.code];
    if (
      field === 'label' ||
      field === 'anchor' ||
      field === 'until' ||
      field === 'members' ||
      field === 'minutes'
    ) {
      out[field] ??= key;
    } else out.section ??= key;
  }
  if (EVENT_FIELDS.every((f) => !out[f]) && !out.section) out.section = ISSUE_MESSAGE.badShape;
  return out;
}

export interface BusyEventLine {
  key: string;
  text: string;
}

/** Busy events that occur on `date` for `memberId` (both meals), as lines for "Fora do habitual". */
export function busyEventLines(
  events: readonly RecurringEvent[],
  date: IsoDate,
  memberId: PersonId,
): BusyEventLine[] {
  const out: BusyEventLine[] = [];
  for (const e of events) {
    if (e.effect !== 'busy' || !e.members.includes(memberId) || !occursOn(e, date)) continue;
    const minutes = e.minutes ?? 0;
    out.push({
      key: e.id,
      text:
        minutes === 0
          ? t('screens.routine.week.eventBusyNone', {
              nome: e.label,
              refeicao: t(MEAL_LOWER[e.meal]),
            })
          : t('screens.routine.week.eventBusy', {
              nome: e.label,
              refeicao: t(MEAL_LOWER[e.meal]),
              n: String(minutes),
            }),
    });
  }
  return out;
}
