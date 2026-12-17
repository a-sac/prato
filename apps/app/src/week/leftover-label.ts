import { leftoverInfo, weekdayOf } from '@prato/domain';
import type { MessageKey } from '@/i18n';
import type { WeekCell, WeekView } from './api.ts';

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** What a leftover row says about its origin: "Sobras do jantar de domingo" (DR-15: text, never colour). */
export interface LeftoverLabel {
  state: 'fridge' | 'frozen' | 'expired';
  /** The origin line's catalog key and its `{day}` variable (a `weekdays.inName` name). */
  from: { key: MessageKey; day: MessageKey };
}

export interface LeftoverLine {
  key: MessageKey;
  vars?: Record<string, string | number>;
}

const UNLIMITED = 99;

/**
 * Leftover label of a cell, from the viewer's projected week (`leftoverOf` is cut by the server when
 * the origin dish is hidden, so nothing about a hidden dish is shown). Age is judged with the week's
 * snapshot rhythm (`leftoverRhythm`), never the current one (ADR-094); a week stored before the
 * snapshot has no rhythm and reads as fridge.
 */
export function leftoverLabel(week: WeekView, cell: WeekCell): LeftoverLabel | null {
  if (cell.leftoverOf === null) return null;
  const rhythm = week.leftoverRhythm ?? { fridgeDays: UNLIMITED, useFreezer: false };
  const info = leftoverInfo(
    cell,
    week.meals,
    rhythm,
    cell.recipeId !== null && week.recipes[cell.recipeId]?.freezes === true,
  );
  if (!info) return null;
  return {
    state: info.state,
    from: {
      key:
        info.root.meal === 'lunch'
          ? 'screens.week.leftoverFromLunch'
          : 'screens.week.leftoverFromDinner',
      day: `weekdays.inName.${DAY_KEYS[weekdayOf(info.root.date)]}` as MessageKey,
    },
  };
}

/** "Fazer a mais" line of a source: `n` = other meals in the viewer's projected `cooksFor`. */
export function cooksMoreLine(cell: WeekCell): LeftoverLine | null {
  const n = cell.cooksFor.filter((k) => k !== cell.key).length;
  if (cell.leftoverOf !== null || n < 1) return null;
  return n === 1
    ? { key: 'screens.week.cooksMoreOne' }
    : { key: 'screens.week.cooksMore', vars: { n } };
}

/** Notes for the swap sheet (AC9): a source moves its leftovers, a leftover becomes a fresh cook. */
export function swapNotes(cell: WeekCell): MessageKey[] {
  if (cell.leftoverOf !== null) return ['screens.week.swapLeftoverNote'];
  return cooksMoreLine(cell) ? ['screens.week.swapSourceNote'] : [];
}
