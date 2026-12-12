import { normaliseName } from '../foods/normalise';
import type { Issue } from '../result';
import type { Sensitivity } from '../sensitivities';
import { ingredientGrams } from './grams';
import { servingSummary } from './summary';
import type { RecipeContent, RecipeFoods } from './types';
import { validateRecipe, type RecipeIssueCode } from './validate';

/** One curated recipe. `id` is permanent and never reused. */
export interface BankEntry {
  readonly id: string;
  readonly content: RecipeContent;
}

/** Limits for the committed bank (spec 027). Changing one needs an ADR. */
export const BANK_RULES = {
  idPattern: /^[a-z0-9]+(-[a-z0-9]+)*$/,
  idMax: 60,
  /** Unlinked counted ingredient: grams per serving, and share of the whole recipe's grams. */
  unlinkedGramsPerServing: 25,
  unlinkedShare: 0.1,
  mainPortionGrams: { min: 150, max: 900 },
  lightPortionGramsMax: 500,
  fatGramsPerServingMax: 30,
} as const;

export const BANK_SOURCE_LABELS = [
  'Receita original Prato',
  'Tradicional portuguesa · versão Prato',
] as const;

/** Normalised word (prefix) in an unlinked ingredient name -> allergens its `contains` must hold. */
export const BANK_ALLERGEN_HINTS: Readonly<Record<string, readonly Sensitivity[]>> = {
  mostarda: ['mustard'],
  sesamo: ['sesame'],
  trigo: ['gluten'],
  farinha: ['gluten'],
  pao: ['gluten'],
  paes: ['gluten'],
  nata: ['milk', 'lactose'],
  leite: ['milk', 'lactose'],
  queijo: ['milk', 'lactose'],
  manteiga: ['milk', 'lactose'],
  ovo: ['eggs'],
  aipo: ['celery'],
  soja: ['soy'],
  ameijoa: ['molluscs'],
  mexilh: ['molluscs'],
  camar: ['crustaceans'],
  tremoco: ['lupin'],
  vinho: ['sulphites'],
  peixe: ['fish'],
  anchov: ['fish'],
  atum: ['fish'],
  bacalhau: ['fish'],
  sardinh: ['fish'],
  amendoa: ['nuts'],
  avel: ['nuts'],
  caju: ['nuts'],
  pinh: ['nuts'],
  pistac: ['nuts'],
  noz: ['nuts'],
  amendoim: ['peanuts'],
  polvo: ['molluscs'],
  lula: ['molluscs'],
  choco: ['molluscs'],
  gamba: ['crustaceans'],
  lagost: ['crustaceans'],
  sapateir: ['crustaceans'],
  iogurt: ['milk', 'lactose'],
  requeij: ['milk', 'lactose'],
  cerveja: ['gluten'],
  massa: ['gluten'],
  cuscuz: ['gluten'],
  bolach: ['gluten'],
  tosta: ['gluten'],
};

/** Phrases removed from a name before hint matching (they share a stem with an allergen but are not one). */
const BANK_HINT_EXCEPTIONS = ['noz moscada', 'chocolate'] as const;

/** Normalised, matched as whole words or phrases in names, steps and notes. */
export const BANK_BANNED_TERMS = [
  'bimby', 'thermomix', 'vorwerk', 'varoma', 'cookidoo', 'monsieur cuisine', 'belem',
  'detox', 'emagrecer', 'queima', 'dieta', 'light', 'fit', 'culpa', 'pecado', 'proibido',
  'milagre', 'saudavel', 'rico em', 'rica em', 'fonte de', 'baixo em', 'zero',
] as const; // prettier-ignore

export const BANK_ISSUE_CODES = [
  'badId',
  'duplicate',
  'unknownKey',
  'badSource',
  'bannedTerm',
  'unlinkedTooMuch',
  'allergenHint',
  'robotOnly',
  'portionRange',
  'fatCap',
] as const;
export type BankIssueCode = RecipeIssueCode | (typeof BANK_ISSUE_CODES)[number] | 'badShape';

export interface BankValidation {
  readonly ok: boolean;
  readonly errors: readonly Issue<BankIssueCode>[];
}

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const BANNED = BANK_BANNED_TERMS.map((t) => new RegExp(`(^| )${t}( |$)`));
const isBanned = (text: string): boolean => {
  const n = normaliseName(text);
  return BANNED.some((re) => re.test(n));
};
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** Total: never throws. Issues carry codes, paths and numbers only, never recipe text. */
export function validateBank(input: unknown, foods: RecipeFoods): BankValidation {
  const errors: Issue<BankIssueCode>[] = [];
  const add = (code: BankIssueCode, path: string, params?: Record<string, number>): void => {
    errors.push(params ? { code, path, params } : { code, path });
  };
  if (!Array.isArray(input)) {
    add('badShape', '');
    return { ok: false, errors };
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  input.forEach((entry: unknown, i) => {
    const p = `[${String(i)}]`;
    if (!isObj(entry)) {
      add('badShape', p);
      return;
    }
    if (Object.keys(entry).some((k) => k !== 'id' && k !== 'content')) add('unknownKey', p);
    const id = entry.id;
    if (typeof id !== 'string' || id.length > BANK_RULES.idMax || !BANK_RULES.idPattern.test(id))
      add('badId', `${p}.id`);
    else if (ids.has(id)) add('duplicate', `${p}.id`);
    else ids.add(id);

    const content = entry.content;
    const res = validateRecipe(content, foods);
    for (const e of [...res.errors, ...res.warnings])
      add(
        e.code,
        `${p}.content${e.path === '' || e.path.startsWith('[') ? '' : '.'}${e.path}`,
        e.params,
      );
    if (!isObj(content)) return;
    const cp = `${p}.content`;

    const name = content.name;
    if (typeof name === 'string') {
      const n = normaliseName(name);
      if (names.has(n)) add('duplicate', `${cp}.name`);
      else names.add(n);
    }
    const source = content.source;
    if (
      !isObj(source) ||
      Object.keys(source).length !== 1 ||
      !(BANK_SOURCE_LABELS as readonly unknown[]).includes(source.label)
    )
      add('badSource', `${cp}.source`);

    const bimby = isObj(content.bimby) ? content.bimby : undefined;
    const texts: [string, string][] = [
      ...(typeof name === 'string' ? [[`${cp}.name`, name] as [string, string]] : []),
      ...strings(content.steps).map((s, j): [string, string] => [`${cp}.steps[${String(j)}]`, s]),
      ...(typeof content.notes === 'string'
        ? [[`${cp}.notes`, content.notes] as [string, string]]
        : []),
      ...strings(bimby?.steps).map((s, j): [string, string] => [
        `${cp}.bimby.steps[${String(j)}]`,
        s,
      ]),
    ];
    for (const [path, t] of texts) if (isBanned(t)) add('bannedTerm', path);
    if (strings(content.equipment).includes('bimby')) add('robotOnly', `${cp}.equipment`);

    if (!res.ok) return;
    const c = content as unknown as RecipeContent;
    ingredientLints(c, cp, foods, add);
    portionLints(c, cp, foods, add);
  });
  return { ok: errors.length === 0, errors };
}

function ingredientLints(
  c: RecipeContent,
  cp: string,
  foods: RecipeFoods,
  add: (code: BankIssueCode, path: string, params?: Record<string, number>) => void,
): void {
  let total = 0;
  let unlinked = 0;
  c.ingredients.forEach((ing, j) => {
    const ip = `${cp}.ingredients[${String(j)}]`;
    const g = ingredientGrams(ing, ing.foodId === undefined ? undefined : foods.get(ing.foodId));
    if (g !== undefined) total += g;
    if (ing.foodId !== undefined) return;
    if (g !== undefined) {
      unlinked += g;
      if (g / c.servings > BANK_RULES.unlinkedGramsPerServing)
        add('unlinkedTooMuch', `${ip}.qty`, { max: BANK_RULES.unlinkedGramsPerServing });
    }
    const words = BANK_HINT_EXCEPTIONS.reduce(
      (n, ex) => n.split(ex).join(' '),
      normaliseName(ing.name),
    )
      .split(' ')
      .filter((w) => w !== '');
    const have = new Set<string>(ing.contains ?? []);
    const hit = Object.entries(BANK_ALLERGEN_HINTS).some(
      ([stem, need]) => words.some((w) => w.startsWith(stem)) && need.some((s) => !have.has(s)),
    );
    if (hit) add('allergenHint', `${ip}.contains`);
  });
  if (total > 0 && unlinked / total > BANK_RULES.unlinkedShare)
    add('unlinkedTooMuch', `${cp}.ingredients`, { max: BANK_RULES.unlinkedShare * 100 });
}

function portionLints(
  c: RecipeContent,
  cp: string,
  foods: RecipeFoods,
  add: (code: BankIssueCode, path: string, params?: Record<string, number>) => void,
): void {
  const s = servingSummary(c, foods);
  const grams = Object.values(s.gramsByCategory).reduce((a, b) => a + b, 0) + s.unverifiedGrams;
  const main = c.meals.length > 0;
  const { min, max } = main
    ? BANK_RULES.mainPortionGrams
    : { min: 0, max: BANK_RULES.lightPortionGramsMax };
  if (grams < min || grams > max) add('portionRange', `${cp}.ingredients`, { min, max });
  if (s.gramsByCategory['fats-oils'] > BANK_RULES.fatGramsPerServingMax)
    add('fatCap', `${cp}.ingredients`, { max: BANK_RULES.fatGramsPerServingMax });
}

export interface BankMix {
  readonly total: number;
  /** Entries with a lunch or dinner meal. */
  readonly main: number;
  readonly breakfast: number;
  readonly snack: number;
  readonly soup: number;
  readonly robot: number;
  readonly easy: number;
  /** `totalMinutes` <= 30. */
  readonly quick: number;
  /** Among `main`: */
  readonly fishSeafood: number;
  readonly lightProtein: number; // legumes, eggs, dairy or none
  readonly redMeat: number;
  readonly packable: number;
}

/** Counts for the per-batch mix rules (AC8). Order-independent. */
export function bankMix(entries: readonly BankEntry[]): BankMix {
  const count = (list: readonly BankEntry[], f: (c: RecipeContent) => boolean): number =>
    list.filter((e) => f(e.content)).length;
  const main = entries.filter((e) => e.content.meals.length > 0);
  return {
    total: entries.length,
    main: main.length,
    breakfast: count(entries, (c) => c.tags.includes('breakfast')),
    snack: count(entries, (c) => c.tags.includes('snack')),
    soup: count(entries, (c) => c.tags.includes('soup')),
    robot: count(entries, (c) => c.bimby !== undefined),
    easy: count(entries, (c) => c.effort === 'easy'),
    quick: count(entries, (c) => c.totalMinutes <= 30),
    fishSeafood: count(main, (c) => c.protein === 'fish' || c.protein === 'seafood'),
    lightProtein: count(main, (c) => ['legumes', 'eggs', 'dairy', 'none'].includes(c.protein)),
    redMeat: count(main, (c) => c.protein === 'redMeat'),
    packable: count(main, (c) => c.tags.includes('packable')),
  };
}
