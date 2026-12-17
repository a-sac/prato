import type { PersonId } from '../context/types';
import type { PlanRulesContent } from '../plan-rules/types';
import type { Eater } from '../planner/types';
import { affinityOf } from './taste';
import type { TasteRating, ValidFoodPrefs } from './types';

/**
 * Recipe ids a person never eats (spec 028 AC3): every `pass` ref plus its alias. `alias` maps a
 * bank ref to the household copy with that `bank_id` (027d), and the two block each other, so a
 * dish passed as an idea stays out once adopted and vice versa. Distinct and sorted.
 */
export function blockedOf(
  taste: Readonly<Record<string, TasteRating>>,
  alias: Readonly<Record<string, string>>,
): string[] {
  const back = new Map<string, string>();
  for (const [ref, copy] of Object.entries(alias)) back.set(copy, ref);
  const out = new Set<string>();
  for (const [ref, rating] of Object.entries(taste)) {
    if (rating !== 'pass') continue;
    out.add(ref);
    const copy = Object.hasOwn(alias, ref) ? alias[ref] : undefined;
    if (copy !== undefined) out.add(copy);
    const idea = back.get(ref);
    if (idea !== undefined) out.add(idea);
  }
  return [...out].sort();
}

/**
 * The one mapping from a person's stored prefs to 030's planner `Eater` (ADR-110). Hard rules
 * (allergies, strict intolerances, excluded foods, passed dishes, the `smallOk` cap) are passed as
 * stored; the planner's own gates enforce them and nothing relaxes them. Every day is a rest day
 * until 039. With `defaultFoodPrefs()` and no alias this equals the pre-028 default eater. Only a
 * validated doc (`ValidFoodPrefs`) is accepted, so stored data never reaches the planner unchecked.
 */
export function eaterFromPrefs(
  memberId: PersonId,
  rules: PlanRulesContent | null,
  prefs: ValidFoodPrefs,
  alias: Readonly<Record<string, string>>,
): Eater {
  const own = affinityOf([prefs.taste], alias);
  return {
    memberId,
    rules,
    dayTypes: ['rest', 'rest', 'rest', 'rest', 'rest', 'rest', 'rest'],
    sensitivities: prefs.sensitivities.map((s) => ({ id: s.id, level: s.level })),
    avoidTags: [...prefs.avoidTags],
    blocked: blockedOf(prefs.taste, alias),
    excludedFoodIds: [...prefs.excludedFoodIds],
    smallOkWeeklyCap: prefs.smallOkWeeklyCap,
    personalSlots: prefs.personalSlots === null ? null : [...prefs.personalSlots],
    // 028e: own ratings only, for this person's single-eater cells (absent when nothing is liked).
    ...(Object.keys(own).length > 0 ? { affinity: own } : {}),
  };
}
