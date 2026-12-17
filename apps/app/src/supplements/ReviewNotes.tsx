import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { ItemReview } from './api';

const list = new Intl.ListFormat('pt-PT', { style: 'long', type: 'conjunction' });

/** True when the item has at least one note (used by the save status, spec 025i1). */
export const hasReviewNote = (r: ItemReview): boolean =>
  r.categories.length > 0 || r.conflicts.length > 0;

/**
 * Advisory notes under an active supplement row (spec 025i1): possible allergen or intolerance
 * conflicts first, then the general category note. Info tone, never red (safety 6). Static text,
 * not a live region. Never says to start, stop or dose.
 */
export function ReviewNotes({ review }: { review: ItemReview }) {
  const label = (id: ItemReview['conflicts'][number]['sensitivity']) =>
    t(`screens.recipes.allergenLabels.${id}` as never);
  const allergies = review.conflicts
    .filter((c) => c.level === 'allergy')
    .map((c) => label(c.sensitivity));
  const intolerances = review.conflicts
    .filter((c) => c.level !== 'allergy')
    .map((c) => label(c.sensitivity));
  if (!hasReviewNote(review)) return null;
  const types = review.categories.map((id) =>
    t(`screens.supplements.review.categories.${id}` as never),
  );
  return (
    <div className="flex flex-col gap-2" data-testid="review-notes">
      {allergies.length > 0 ? (
        <NoticeBox tone="info">
          <p className="text-sm">
            {t('screens.supplements.review.allergy', { list: list.format(allergies) })}
          </p>
        </NoticeBox>
      ) : null}
      {intolerances.length > 0 ? (
        <NoticeBox tone="info">
          <p className="text-sm">
            {t('screens.supplements.review.intolerance', { list: list.format(intolerances) })}
          </p>
        </NoticeBox>
      ) : null}
      {types.length > 0 ? (
        <NoticeBox tone="info">
          <p className="text-sm">{t('screens.supplements.review.category')}</p>
          <p className="text-sm">
            {t('screens.supplements.review.type', { list: list.format(types) })}
          </p>
          <p className="text-sm text-ink-muted">{t('screens.supplements.review.basis')}</p>
        </NoticeBox>
      ) : null}
    </div>
  );
}
