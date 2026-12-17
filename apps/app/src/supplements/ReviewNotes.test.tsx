import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { t } from '@/i18n';
import { ptPT } from '@/i18n/pt-PT';
import type { ItemReview } from './api';
import { ReviewNotes } from './ReviewNotes';
import contentJson from '../../../../content/supplements/review-categories.json';

// Spec 025i1: advisory notes, ids only in, copy from the catalog.
afterEach(cleanup);

const r = (over: Partial<ItemReview>): ItemReview => ({ categories: [], conflicts: [], ...over });
const copy = ptPT.screens.supplements.review;

describe('ReviewNotes', () => {
  it('renders nothing without notes', () => {
    const { container } = render(<ReviewNotes review={r({})} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the category note with a formatted type list and the basis line', () => {
    render(<ReviewNotes review={r({ categories: ['iron', 'zinc', 'vitaminD'] })} />);
    expect(screen.getByText(copy.category)).toBeInTheDocument();
    expect(screen.getByText('Tipo: Ferro, Zinco e Vitamina D')).toBeInTheDocument();
    expect(screen.getByText(copy.basis)).toBeInTheDocument();
  });

  it('shows allergy and intolerance conflicts first, with allergen labels', () => {
    const { container } = render(
      <ReviewNotes
        review={r({
          categories: ['iron'],
          conflicts: [
            { sensitivity: 'fish', level: 'allergy' },
            { sensitivity: 'milk', level: 'allergy' },
            { sensitivity: 'lactose', level: 'strict' },
            { sensitivity: 'gluten', level: 'smallOk' },
          ],
        })}
      />,
    );
    const text = container.textContent;
    expect(text).toContain(
      'Pode conter peixe e leite, que indicaste como alergia. Confirma no rótulo.',
    );
    expect(text).toContain(
      'Pode conter glúten e lactose, que indicaste como intolerância. Confirma no rótulo.'.replace(
        'glúten e lactose',
        'lactose e glúten',
      ),
    );
    expect(text.indexOf('alergia')).toBeLessThan(text.indexOf(copy.category));
  });

  it('uses the info tone, never danger, and is axe clean', async () => {
    const { container } = render(
      <ReviewNotes
        review={r({
          categories: ['stimulant'],
          conflicts: [{ sensitivity: 'soy', level: 'strict' }],
        })}
      />,
    );
    const tones = [...container.querySelectorAll('[data-tone]')].map((e) =>
      e.getAttribute('data-tone'),
    );
    expect(tones.length).toBe(2);
    expect(tones.every((x) => x === 'info')).toBe(true);
    expect(container.querySelector('[role="alert"],[aria-live]')).toBeNull();
    const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(res.violations).toEqual([]);
  });

  it('keeps category labels equal to the committed content names (no drift)', () => {
    const content = contentJson as { categories: { id: string; name: string }[] };
    for (const c of content.categories) {
      expect(t(`screens.supplements.review.categories.${c.id}` as never)).toBe(c.name);
    }
    expect(Object.keys(copy.categories).sort()).toEqual(content.categories.map((c) => c.id).sort());
  });
});
