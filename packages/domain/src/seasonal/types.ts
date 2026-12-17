import type { IsoDate } from '../dates';

/** Bounds of the seasonal calendar and its uses. */
export const SEASONAL = {
  /** A product bought at least this often (decayed count) is "habitual": not suggested. */
  habitual: 1,
  /** A recipe counts as seasonal when a seasonal ingredient has at least this many grams per serving. */
  minGramsPerServing: 30,
  /** Most food ids a planner input may carry. */
  maxFoodIds: 200,
  maxItems: 100,
  phraseMin: 2,
  phraseMax: 30,
} as const;

export const SEASONAL_SOURCES = ['dge-2013', 'dgs-2012'] as const;
export type SeasonalSource = (typeof SEASONAL_SOURCES)[number];

export const SEASONAL_ISSUE_CODES = [
  'badShape',
  'badId',
  'duplicate',
  'unknownFood',
  'notProduce',
  'allergen',
  'badMonths',
  'yearRound',
  'badBuy',
  'badPhrase',
  'badSource',
] as const;
export type SeasonalIssueCode = (typeof SEASONAL_ISSUE_CODES)[number];

export interface SeasonalItem {
  readonly id: string;
  readonly foodIds: readonly string[];
  readonly buy: string | null;
  readonly phrase: string | null;
  readonly months: readonly number[];
  readonly sources: readonly SeasonalSource[];
}

export interface SeasonalCalendar {
  readonly version: 1;
  readonly region: 'PT-continente';
  readonly items: readonly SeasonalItem[];
}

export interface SeasonalSuggestion {
  readonly itemId: string;
  readonly key: `food:${string}`;
  readonly phrase: string;
}

export type WeekStart = IsoDate;
