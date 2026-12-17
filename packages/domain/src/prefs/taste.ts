import { normaliseName } from '../foods/normalise';
import type { IsoDate } from '../dates';
import { hardHit, prepareEaters } from '../planner/eligible';
import type { Eater, PlannerRecipe } from '../planner/types';
import type { TasteRating } from './types';

/** Cards one deck call returns (spec 028 AC12). */
export const DECK_SIZE = 20;

/** Score of one member's view of a dish: love 1, like 0.5, otherwise 0. */
const SCORE: Readonly<Record<TasteRating, number>> = { pass: 0, like: 0.5, love: 1 };

/** Bank ref ↔ household copy pairs, both ways (027d). */
function partners(alias: Readonly<Record<string, string>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [ref, copy] of Object.entries(alias)) {
    out.set(ref, copy);
    out.set(copy, ref);
  }
  return out;
}

/**
 * The household's taste per recipe id (spec 028 AC12): the mean over members (`tastes`, one record
 * per member) of love 1 / like 0.5 / otherwise 0. A member's rating of a bank ref also counts for
 * the household copy with that `bank_id` and vice versa (the alias); if they rated both, a `pass`
 * on either wins (`blockedOf` blocks both), else the higher one. Only ids with a value above 0 are
 * listed, so the result is in (0, 1], order-invariant in members and alias-symmetric. Ratings of
 * unknown refs only add keys no recipe has, so they never change a pick.
 */
export function affinityOf(
  tastes: readonly Readonly<Record<string, TasteRating>>[],
  alias: Readonly<Record<string, string>>,
): Record<string, number> {
  if (tastes.length === 0) return {};
  const pair = partners(alias);
  const keys = new Set<string>();
  for (const t of tastes)
    for (const ref of Object.keys(t)) {
      keys.add(ref);
      const p = pair.get(ref);
      if (p !== undefined) keys.add(p);
    }
  const out: Record<string, number> = {};
  for (const key of [...keys].sort()) {
    const p = pair.get(key);
    let sum = 0;
    for (const t of tastes) {
      const own = Object.hasOwn(t, key) ? t[key] : undefined;
      const other = p !== undefined && Object.hasOwn(t, p) ? t[p] : undefined;
      if (own === 'pass' || other === 'pass') continue;
      sum += Math.max(own ? SCORE[own] : 0, other ? SCORE[other] : 0);
    }
    if (sum > 0) out[key] = sum / tastes.length;
  }
  return out;
}

/** A dish the deck may show: its planner view (id = household uuid or bank ref) and name. */
export interface DeckSource {
  readonly recipe: PlannerRecipe;
  readonly name: string;
}

export interface DeckCard {
  readonly ref: string;
  readonly name: string;
  readonly totalMinutes: number;
  readonly tags: readonly string[];
  readonly origin: 'house' | 'idea';
}

/** Any fixed date: only hard hits are judged, and they do not depend on the day. */
const ANY_START: IsoDate = '2026-01-05';

const byName = (a: DeckSource, b: DeckSource): number => {
  const x = normaliseName(a.name);
  const y = normaliseName(b.name);
  if (x !== y) return x < y ? -1 : 1;
  return a.recipe.id < b.recipe.id ? -1 : a.recipe.id > b.recipe.id ? 1 : 0;
};

/**
 * The taste deck of one person (spec 028 AC12): their unrated household dishes by name, then
 * unrated ideas by name, minus every dish that is a hard hit for **their own** eater (allergy,
 * strict intolerance, excluded food, blocked), so nobody is asked to rate what they never eat and
 * the deck never depends on another member's choices. A dish counts as rated when it or its alias
 * is. `cards` holds the first `DECK_SIZE`; `left` counts them all.
 */
export function deckCards(input: {
  readonly house: readonly DeckSource[];
  readonly ideas: readonly DeckSource[];
  readonly taste: Readonly<Record<string, TasteRating>>;
  readonly alias: Readonly<Record<string, string>>;
  readonly eater: Eater;
}): { readonly cards: DeckCard[]; readonly left: number } {
  const pair = partners(input.alias);
  // Hard hits do not depend on the plan: judge without one (no buckets to build).
  const [p] = prepareEaters({
    start: ANY_START,
    eaters: [{ ...input.eater, rules: null }],
    categoryOfFood: {},
  });
  const rated = (id: string): boolean => {
    const other = pair.get(id);
    return (
      Object.hasOwn(input.taste, id) || (other !== undefined && Object.hasOwn(input.taste, other))
    );
  };
  const keep = (s: DeckSource): boolean =>
    !rated(s.recipe.id) && p !== undefined && hardHit(p, s.recipe) === null;
  const card =
    (origin: DeckCard['origin']) =>
    (s: DeckSource): DeckCard => ({
      ref: s.recipe.id,
      name: s.name,
      totalMinutes: s.recipe.totalMinutes,
      tags: [...s.recipe.tags],
      origin,
    });
  const all = [
    ...[...input.house].filter(keep).sort(byName).map(card('house')),
    ...[...input.ideas].filter(keep).sort(byName).map(card('idea')),
  ];
  return { cards: all.slice(0, DECK_SIZE), left: all.length };
}
