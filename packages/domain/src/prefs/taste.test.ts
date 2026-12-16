import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { recipeArb } from '../../test/arbitraries/planner';
import { BANK_IDS, foodPrefsArb, HOUSE_IDS, REFS } from '../../test/arbitraries/prefs';
import { hardHit, prepareEaters } from '../planner/eligible';
import type { PlannerRecipe } from '../planner/types';
import { bankRef } from '../recipes/pool';
import { defaultEater } from '../week/input';
import { eaterFromPrefs } from './eater';
import { affinityOf, DECK_SIZE, deckCards, type DeckSource } from './taste';
import { TASTE_RATINGS, type TasteRating } from './types';

const OPTS = { numRuns: 200, seed: 28_005 } as const;
const [H0 = '', H1 = '', H2 = ''] = HOUSE_IDS;
const [B0 = '', B1 = ''] = BANK_IDS;

/** A partial bank ref → household copy map (027d: one copy per bank id, one bank id per copy). */
const aliasArb: fc.Arbitrary<Record<string, string>> = fc
  .tuple(fc.shuffledSubarray(BANK_IDS), fc.shuffledSubarray(HOUSE_IDS))
  .map(([b, h]) =>
    Object.fromEntries(
      b.slice(0, Math.min(b.length, h.length)).map((id, i) => [bankRef(id), h[i] ?? '']),
    ),
  );

const tasteArb = fc.dictionary(fc.constantFrom(...REFS), fc.constantFrom(...TASTE_RATINGS), {
  maxKeys: REFS.length,
});

/** The partner of a ref under the alias (bank ref ↔ household copy), if any. */
function partnerOf(ref: string, alias: Readonly<Record<string, string>>): string | undefined {
  for (const [b, h] of Object.entries(alias)) {
    if (b === ref) return h;
    if (h === ref) return b;
  }
  return undefined;
}

describe('affinityOf (spec 028 AC12, P8)', () => {
  it('is the mean over members of love 1 / like 0.5 / otherwise 0', () => {
    const t1: Record<string, TasteRating> = { [H0]: 'love', [H1]: 'like', [H2]: 'pass' };
    const t2: Record<string, TasteRating> = { [H0]: 'like' };
    expect(affinityOf([t1, t2], {})).toEqual({ [H0]: 0.75, [H1]: 0.25 });
    expect(affinityOf([t1], {})).toEqual({ [H0]: 1, [H1]: 0.5 });
    expect(affinityOf([], {})).toEqual({});
    expect(affinityOf([{}, {}], {})).toEqual({});
  });

  it('a rating counts for the ref and its alias; a pass on either side wins', () => {
    const alias = { [bankRef(B0)]: H0, [bankRef(B1)]: H1 };
    expect(affinityOf([{ [bankRef(B0)]: 'love' }, {}], alias)).toEqual({
      [bankRef(B0)]: 0.5,
      [H0]: 0.5,
    });
    expect(affinityOf([{ [bankRef(B1)]: 'love', [H1]: 'pass' }], alias)).toEqual({});
    expect(affinityOf([{ [bankRef(B1)]: 'like', [H1]: 'love' }], alias)).toEqual({
      [bankRef(B1)]: 1,
      [H1]: 1,
    });
  });

  it('P8: values in (0, 1], order-invariant in members, alias-symmetric, by brute force', () => {
    fc.assert(
      fc.property(fc.array(tasteArb, { minLength: 0, maxLength: 2 }), aliasArb, (tastes, alias) => {
        const out = affinityOf(tastes, alias);
        for (const v of Object.values(out)) {
          expect(v).toBeGreaterThan(0);
          expect(v).toBeLessThanOrEqual(1);
        }
        expect(affinityOf([...tastes].reverse(), alias)).toEqual(out);
        for (const ref of REFS) {
          const p = partnerOf(ref, alias);
          if (p !== undefined) expect(out[p]).toBe(out[ref]);
          // Independent statement of the rule.
          const per = tastes.map((t): number => {
            const rs = [t[ref], p === undefined ? undefined : t[p]];
            if (rs.includes('pass')) return 0;
            return rs.includes('love') ? 1 : rs.includes('like') ? 0.5 : 0;
          });
          const mean = per.length === 0 ? 0 : per.reduce((a, b) => a + b, 0) / per.length;
          expect(out[ref] ?? 0).toBe(mean);
        }
        for (const k of Object.keys(out)) expect(REFS).toContain(k);
      }),
      OPTS,
    );
  });
});

const source = (r: PlannerRecipe, name: string): DeckSource => ({ recipe: r, name });

function plain(id: string, over: Partial<PlannerRecipe> = {}): PlannerRecipe {
  return {
    id,
    known: true,
    meals: ['lunch', 'dinner'],
    totalMinutes: 20,
    activeMinutes: 10,
    equipment: [],
    contains: [],
    tags: ['rice'],
    protein: 'none',
    servings: 2,
    ingredients: [{ key: 'a', foodId: 'f-rice', grams: 100 }],
    ...over,
  };
}

describe('deckCards (spec 028 AC12)', () => {
  const eater = defaultEater('m-a', null);

  it('house dishes by name, then ideas by name; rated and alias-rated refs are left out', () => {
    const house = [
      source(plain(H0), 'Sopa de legumes'),
      source(plain(H1), 'Arroz de pato'),
      source(plain(H2), 'Bacalhau à Brás'),
    ];
    const ideas = [source(plain(bankRef(B1)), 'Caril'), source(plain(bankRef(B0)), 'Açorda')];
    const alias = { [bankRef('idea-c')]: H2 };
    const out = deckCards({
      house,
      ideas,
      taste: { [bankRef('idea-c')]: 'like' },
      alias,
      eater,
    });
    expect(out.cards.map((c) => [c.ref, c.origin])).toEqual([
      [H1, 'house'],
      [H0, 'house'],
      [bankRef(B0), 'idea'],
      [bankRef(B1), 'idea'],
    ]);
    expect(out.left).toBe(4);
    expect(out.cards[0]).toEqual({
      ref: H1,
      name: 'Arroz de pato',
      totalMinutes: 20,
      tags: ['rice'],
      origin: 'house',
    });
  });

  it('never lists a hard hit for the eater (allergy, strict, excluded food, blocked)', () => {
    const e = {
      ...eater,
      sensitivities: [
        { id: 'peanuts', level: 'allergy' },
        { id: 'gluten', level: 'smallOk' },
      ] as const,
      excludedFoodIds: ['f-tomato'],
    };
    const house = [
      source(plain(H0, { contains: ['peanuts'] }), 'A'),
      source(plain(H1, { contains: ['gluten'] }), 'B'),
      source(plain(H2, { ingredients: [{ key: 't', foodId: 'f-tomato', grams: 50 }] }), 'C'),
    ];
    const out = deckCards({ house, ideas: [], taste: {}, alias: {}, eater: e });
    expect(out.cards.map((c) => c.ref)).toEqual([H1]);
  });

  it(`returns at most ${String(DECK_SIZE)} cards and counts every one left`, () => {
    const house = Array.from({ length: 30 }, (_, i) =>
      source(plain(`h-${String(i).padStart(2, '0')}`), `Prato ${String(i).padStart(2, '0')}`),
    );
    const out = deckCards({ house, ideas: [], taste: {}, alias: {}, eater });
    expect(out.cards).toHaveLength(DECK_SIZE);
    expect(out.left).toBe(30);
  });

  it('property: cards are unrated, not hard hits, at most DECK_SIZE, and left counts them all', () => {
    const recipesArb = fc.tuple(
      ...HOUSE_IDS.map(recipeArb),
      ...BANK_IDS.map((b) => recipeArb(bankRef(b))),
    );
    fc.assert(
      fc.property(recipesArb, foodPrefsArb, aliasArb, (recipes, prefs, alias) => {
        const house = recipes.slice(0, HOUSE_IDS.length).map((r, i) => source(r, `n${String(i)}`));
        const ideas = recipes.slice(HOUSE_IDS.length).map((r, i) => source(r, `i${String(i)}`));
        const e = eaterFromPrefs('m-a', null, prefs, alias);
        const [p] = prepareEaters({ start: '2026-03-02', eaters: [e], categoryOfFood: {} });
        const out = deckCards({ house, ideas, taste: prefs.taste, alias, eater: e });
        expect(out.cards.length).toBeLessThanOrEqual(DECK_SIZE);
        expect(out.left).toBeGreaterThanOrEqual(out.cards.length);
        const expected = [...house, ...ideas].filter((s) => {
          const partner = partnerOf(s.recipe.id, alias);
          const rated =
            prefs.taste[s.recipe.id] !== undefined ||
            (partner !== undefined && prefs.taste[partner] !== undefined);
          return !rated && p !== undefined && hardHit(p, s.recipe) === null;
        });
        expect(out.left).toBe(expected.length);
        expect(new Set(out.cards.map((c) => c.ref))).toEqual(
          new Set(expected.slice(0, DECK_SIZE).map((s) => s.recipe.id)),
        );
      }),
      OPTS,
    );
  });
});
