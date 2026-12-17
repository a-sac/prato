import type { NoveltyLevel } from './types';

const MAX_NEW: Readonly<Record<NoveltyLevel, number>> = {
  none: 0,
  usual: 1,
  balanced: 2,
  adventurous: 3,
};

/**
 * The planner's weekly cap on new recipes for a household novelty level (028d, AC11). An absent
 * level is `balanced`, the fixed 2 used before 028.
 */
export function maxNewOf(level: NoveltyLevel | undefined): number {
  return MAX_NEW[level ?? 'balanced'];
}
