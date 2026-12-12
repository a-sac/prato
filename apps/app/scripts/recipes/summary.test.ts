import { describe, expect, it } from 'vitest';
import { recipeFoods, type BankEntry } from '@prato/domain';
import { renderSummary } from './summary.ts';

const foods = recipeFoods(
  [
    {
      id: 'f-veg',
      category: 'vegetables',
    },
  ],
  { 'f-veg': [] },
);
const entry: BankEntry = {
  id: 'prato-teste',
  content: {
    v: 1,
    name: 'Prato | teste',
    servings: 2,
    meals: ['lunch'],
    totalMinutes: 20,
    activeMinutes: 10,
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags: [],
    ingredients: [
      { key: 'i1', name: 'Legume', qty: 400, unit: 'g', foodId: 'f-veg' },
      { key: 'i2', name: 'Pimenta', qty: null, unit: 'g', contains: [] },
    ],
    steps: ['Cozer.'],
  },
};

describe('bank:summary', () => {
  it('renders a Markdown table row per entry', () => {
    const lines = renderSummary([entry], foods);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(
      '| prato-teste | Prato / teste | lunch | none | 20 | easy |  | Pimenta |  | vegetables 200 |',
    );
  });
});
