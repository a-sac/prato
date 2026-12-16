import fc from 'fast-check';
import type { ReviewContent } from '../../src/supplements';
import { REVIEW_CATEGORY_IDS } from '../../src/supplements';

const ALIASES: Record<string, string> = {
  iron: 'ferro',
  vitaminA: 'retinol',
  vitaminD: 'vitamina d',
  vitaminE: 'tocoferol',
  vitaminK: 'menaquinona',
  zinc: 'zinco',
  selenium: 'selenio',
  magnesium: 'magnesio',
  stimulant: 'cafeina',
  weightLoss: 'fat burner',
  hormonal: 'dhea',
  herbalInteraction: 'hipericao',
};
const GATES: Record<string, ReviewContent['categories'][number]['doseAbove']> = {
  vitaminA: [{ amount: 3000, unit: 'mcg' }, { amount: 10000, unit: 'IU' }],
  vitaminD: [{ amount: 100, unit: 'mcg' }, { amount: 4000, unit: 'IU' }],
  zinc: [{ amount: 25, unit: 'mg' }],
  magnesium: [{ amount: 1, unit: 'g' }],
}; // prettier-ignore

/** Synthetic mini content with the same shape as the committed file. */
export const MINI: ReviewContent = {
  version: 1,
  reviewedOn: '2026-01-01',
  sources: [
    { id: 's1', publisher: 'EFSA', title: 'Synthetic', url: 'https://www.efsa.europa.eu/x' },
  ],
  categories: REVIEW_CATEGORY_IDS.map((id) => ({
    id,
    name: id,
    aliases: [ALIASES[id] ?? id],
    ...(id === 'stimulant' ? { unless: ['sem cafeina'] } : {}),
    ...(GATES[id] ? { doseAbove: GATES[id] } : {}),
    sources: ['s1'],
    rationale: 'Synthetic.',
  })),
  ingredients: [
    { id: 'milk', aliases: ['whey'], contains: ['milk', 'lactose'], sources: ['s1'] },
    { id: 'lactose', aliases: ['lactose'], contains: ['lactose'], sources: ['s1'] },
    { id: 'fish', aliases: ['omega 3'], contains: ['fish'], sources: ['s1'] },
  ],
  freeFrom: [{ phrase: 'sem lactose', removes: ['lactose'] }],
};

export const wordArb = fc.constantFrom('suplemento', 'a', 'b', 'forte', 'mix', 'plus', 'x1');
export const fillerArb = fc.array(wordArb, { maxLength: 3 }).map((w) => w.join(' '));
/** Random case, accent-ish and punctuation noise that normalisation must fold away. */
export const noiseArb = fc.constantFrom(
  (s: string) => s.toUpperCase(),
  (s: string) => s.replaceAll(' ', '  '),
  (s: string) => s.replaceAll(' ', ' - '),
  (s: string) => ` ${s}. `,
  (s: string) => s.normalize('NFD'),
);

/** Exception phrases (current and former) that must never hide an allergen hint. */
export const exceptionPhraseArb = fc.constantFrom(
  'sem cafeina', 'caffeine free', 'algas', 'algae', 'vegan', 'vegano', 'leite de coco',
  'leite de soja', 'milk thistle', 'trigo sarraceno', 'noz moscada', 'sem estimulantes',
); // prettier-ignore
