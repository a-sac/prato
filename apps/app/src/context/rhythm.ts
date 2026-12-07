import { CONTEXT_BOUNDS } from '@prato/domain';
import type { CookingRhythm, Weekday } from '@prato/domain';
import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';
import type { HouseholdMember } from '@/household/api';

type Kind = CookingRhythm['kind'];

/** Display order of the rhythm kinds (spec 029d AC2). */
export const RHYTHM_KINDS = [
  'everyMeal',
  'cookOnceEatTwice',
  'everyFewDays',
  'batch',
] as const satisfies readonly Kind[];

export const KIND_LABEL: Record<Kind, MessageKey> = {
  everyMeal: 'screens.routine.rhythm.kind.everyMeal',
  cookOnceEatTwice: 'screens.routine.rhythm.kind.cookOnceEatTwice',
  everyFewDays: 'screens.routine.rhythm.kind.everyFewDays',
  batch: 'screens.routine.rhythm.kind.batch',
};

export const KIND_HINT: Record<Kind, MessageKey> = {
  everyMeal: 'screens.routine.rhythm.kindHint.everyMeal',
  cookOnceEatTwice: 'screens.routine.rhythm.kindHint.cookOnceEatTwice',
  everyFewDays: 'screens.routine.rhythm.kindHint.everyFewDays',
  batch: 'screens.routine.rhythm.kindHint.batch',
};

export const MINUTES_LADDER = [0, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240] as const;

/** The ladder plus the stored value when it is off the ladder, sorted and unique. */
export function minutesOptions(current: number): number[] {
  return [...new Set<number>([...MINUTES_LADDER, current])].sort((a, b) => a - b);
}

const SUNDAY: Weekday = 6;

/** Whole rhythm with the new kind; `batch` with no days defaults to Sunday (DR-2). */
export function chooseKind(rhythm: CookingRhythm, kind: Kind): CookingRhythm {
  const batchDays = kind === 'batch' && rhythm.batchDays.length === 0 ? [SUNDAY] : rhythm.batchDays;
  return { ...rhythm, kind, batchDays };
}

/** `null` when adding would exceed the bound. */
export function toggleBatchDay(
  rhythm: CookingRhythm,
  day: Weekday,
  on: boolean,
): CookingRhythm | null {
  const without = rhythm.batchDays.filter((d) => d !== day);
  if (!on) return { ...rhythm, batchDays: without };
  if (without.length >= CONTEXT_BOUNDS.batchDays.max) return null;
  return { ...rhythm, batchDays: [...without, day].sort((a, b) => a - b) };
}

export const EITHER = 'either';

/** "Qualquer um", the caller, the others; "Outra pessoa" only when the stored cook is unknown. */
export function cookOptions(
  members: readonly HouseholdMember[],
  current: string,
): { value: string; label: string }[] {
  const options = [
    { value: EITHER, label: t('screens.routine.cooking.either') },
    ...members.map((m) => ({
      value: m.id,
      label: m.isSelf ? t('screens.routine.pattern.self', { nome: m.displayName }) : m.displayName,
    })),
  ];
  if (!options.some((o) => o.value === current)) {
    options.push({ value: current, label: t('screens.routine.cooking.unknownCook') });
  }
  return options;
}
