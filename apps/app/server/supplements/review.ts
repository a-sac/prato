/**
 * Supplement review notes for the API (spec 025i1). The curated, sourced content is validated
 * once per server instance (a bad file fails loudly at first use, never silently). The result is
 * closed ids only (category ids, sensitivity ids and levels): no text, no name, no note. The
 * sensitivities are the caller's own (`ownSensitivities` reads only `sdb.own`), never the peer's.
 */
import {
  prepareReview,
  type PreparedReview,
  type ReviewCategoryId,
  type Sensitivity,
  type SensitivityLevel,
  type Supplement,
  supplementReview,
  validateReviewContent,
} from '@prato/domain';
import reviewJson from '../../../../content/supplements/review-categories.json' with { type: 'json' };
import type { ScopedDb } from '../db/scoped.ts';
import { ownSensitivities, StoredPrefsInvalid } from '../prefs/store.ts';

export interface ItemReview {
  categories: ReviewCategoryId[];
  conflicts: { sensitivity: Sensitivity; level: SensitivityLevel }[];
}

let cached: PreparedReview | undefined;

export function preparedReview(): PreparedReview {
  if (cached) return cached;
  const r = validateReviewContent(reviewJson);
  if (!r.ok) throw new Error('review_content_invalid');
  cached = prepareReview(r.value);
  return cached;
}

/**
 * A reviewer for the caller's items. A stored prefs doc that no longer loads only drops the
 * conflict hints (the notes are advisory); it never fails the supplements list.
 */
export async function reviewerFor(
  sdb: Pick<ScopedDb, 'own'>,
): Promise<(s: Pick<Supplement, 'spec' | 'source'>) => ItemReview> {
  const prepared = preparedReview();
  let sensitivities: { id: Sensitivity; level: SensitivityLevel }[] = [];
  try {
    sensitivities = await ownSensitivities(sdb);
  } catch (e) {
    if (!(e instanceof StoredPrefsInvalid)) throw e;
  }
  return (s) => {
    const r = supplementReview(s, prepared, sensitivities);
    return { categories: r.categories, conflicts: r.conflicts };
  };
}
