import { EQUIPMENT } from '../context/types';
import type { Issue } from '../result';
import { SENSITIVITIES } from '../sensitivities';
import { isPlainText } from '../text';
import { RECIPE_BOUNDS as B } from './bounds';
import { ingredientGrams } from './grams';
import {
  DERIVED_PROTEIN_TAGS,
  INGREDIENT_UNITS,
  RECIPE_EFFORTS,
  RECIPE_PROTEINS,
  RECIPE_TAGS,
  type RecipeFoods,
} from './types';

export const RECIPE_ERROR_CODES = [
  'unknownKey',
  'badShape',
  'badText',
  'blank',
  'tooLong',
  'badUrl',
  'outOfBounds',
  'badStep',
  'notFinite',
  'tooMany',
  'duplicate',
  'noMeal',
  'unknownValue',
  'derivedTag',
  'activeOverTotal',
  'unknownFoodId',
  'notConvertible',
  'missingContains',
] as const;
export const RECIPE_WARNING_CODES = ['qbCounted'] as const;
export const RECIPE_ISSUE_CODES = [...RECIPE_ERROR_CODES, ...RECIPE_WARNING_CODES] as const;
export type RecipeErrorCode = (typeof RECIPE_ERROR_CODES)[number];
export type RecipeWarningCode = (typeof RECIPE_WARNING_CODES)[number];
export type RecipeIssueCode = RecipeErrorCode | RecipeWarningCode;

export interface RecipeValidation {
  readonly ok: boolean;
  readonly errors: readonly Issue<RecipeErrorCode>[];
  readonly warnings: readonly Issue<RecipeWarningCode>[];
}

type Obj = Readonly<Record<string, unknown>>;
const MEALS: readonly string[] = ['lunch', 'dinner'];
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const get = (o: Obj, k: string): unknown => (has(o, k) ? o[k] : undefined);
const join = (p: string, k: string | number): string =>
  typeof k === 'number' ? `${p}[${String(k)}]` : p === '' ? k : `${p}.${k}`;
const len = (s: string): number => Array.from(s).length;
const WS = /\s/;

const TOP_KEYS = [
  'v', 'name', 'servings', 'meals', 'totalMinutes', 'activeMinutes', 'effort', 'equipment',
  'protein', 'tags', 'ingredients', 'steps', 'bimby', 'notes', 'source',
]; // prettier-ignore
const ING_KEYS = ['key', 'name', 'qty', 'unit', 'foodId', 'gramsEach', 'contains'];
const BIMBY_KEYS = ['steps', 'totalMinutes', 'activeMinutes'];
const SOURCE_KEYS = ['label', 'url'];

/** Total: never throws. Issues carry codes, paths and numbers only, never recipe text. */
export function validateRecipe(input: unknown, foods: RecipeFoods): RecipeValidation {
  const errors: Issue<RecipeErrorCode>[] = [];
  const warnings: Issue<RecipeWarningCode>[] = [];
  const err = (code: RecipeErrorCode, path: string, params?: Record<string, number>): undefined => {
    errors.push(params ? { code, path, params } : { code, path });
    return undefined;
  };

  const keysOk = (o: Obj, allowed: readonly string[], p: string): void => {
    if (Object.keys(o).some((k) => !allowed.includes(k))) err('unknownKey', p);
  };
  const req = (o: Obj, k: string, p: string): unknown => {
    const v = get(o, k);
    if (v === undefined) err('badShape', join(p, k));
    return v;
  };

  /** A finite number or undefined (after reporting). */
  const num = (v: unknown, p: string): number | undefined => {
    if (typeof v !== 'number') err('badShape', p);
    else if (!Number.isFinite(v)) err('notFinite', p);
    else return v;
    return undefined;
  };
  const int = (v: unknown, p: string, min: number, max: number): number | undefined => {
    const n = num(v, p);
    if (n === undefined) return undefined;
    if (!Number.isInteger(n) || n < min || n > max) err('outOfBounds', p, { min, max });
    else return n;
    return undefined;
  };
  const text = (v: unknown, p: string, max: number, multiline: boolean): string | undefined => {
    if (typeof v !== 'string') err('badShape', p);
    else if (!isPlainText(v, { lineBreaks: multiline })) err('badText', p);
    else if (v !== v.trim()) err('badShape', p);
    else if (v === '') err('blank', p);
    else if (len(v) > max) err('tooLong', p, { max });
    else return v;
    return undefined;
  };
  /** Closed vocabulary list: distinct, known values. */
  const vocab = (
    v: unknown,
    p: string,
    list: readonly string[],
    max: number,
    derived: readonly string[] = [],
  ): string[] => {
    const out: string[] = [];
    if (!Array.isArray(v)) {
      err('badShape', p);
      return out;
    }
    if (v.length > max) err('tooMany', p, { max });
    const seen = new Set<string>();
    v.forEach((x: unknown, i) => {
      const ip = join(p, i);
      if (typeof x !== 'string') err('badShape', ip);
      else if (derived.includes(x)) err('derivedTag', ip);
      else if (!list.includes(x)) err('unknownValue', ip);
      else if (seen.has(x)) err('duplicate', ip);
      else {
        seen.add(x);
        out.push(x);
      }
    });
    return out;
  };
  const stepList = (v: unknown, p: string): void => {
    if (!Array.isArray(v)) {
      err('badShape', p);
      return;
    }
    if (v.length < B.steps.min) err('outOfBounds', p, B.steps);
    else if (v.length > B.steps.max) err('tooMany', p, { max: B.steps.max });
    v.slice(0, B.steps.max).forEach((s: unknown, i) => text(s, join(p, i), B.text.step, true));
  };
  const times = (o: Obj, p: string): void => {
    const total = int(
      req(o, 'totalMinutes', p),
      join(p, 'totalMinutes'),
      B.minutes.min,
      B.minutes.max,
    );
    const active = int(
      req(o, 'activeMinutes', p),
      join(p, 'activeMinutes'),
      B.minutes.min,
      B.minutes.max,
    );
    if (total !== undefined && active !== undefined && active > total)
      err('activeOverTotal', join(p, 'activeMinutes'), { max: total });
  };

  if (!isObj(input)) {
    err('badShape', '');
    return { ok: false, errors, warnings };
  }
  keysOk(input, TOP_KEYS, '');
  if (req(input, 'v', '') !== undefined && get(input, 'v') !== 1) err('badShape', 'v');
  text(req(input, 'name', ''), 'name', B.text.name, false);
  int(req(input, 'servings', ''), 'servings', B.servings.min, B.servings.max);
  times(input, '');

  const tags = vocab(req(input, 'tags', ''), 'tags', RECIPE_TAGS, B.tags.max, DERIVED_PROTEIN_TAGS);
  const mealsRaw = req(input, 'meals', '');
  vocab(mealsRaw, 'meals', MEALS, MEALS.length);
  if (
    Array.isArray(mealsRaw) &&
    mealsRaw.length === 0 &&
    !tags.includes('breakfast') &&
    !tags.includes('snack')
  )
    err('noMeal', 'meals');
  vocab(req(input, 'equipment', ''), 'equipment', EQUIPMENT, EQUIPMENT.length);

  const effort = req(input, 'effort', '');
  if (
    effort !== undefined &&
    (typeof effort !== 'string' || !RECIPE_EFFORTS.includes(effort as never))
  )
    err(typeof effort === 'string' ? 'unknownValue' : 'badShape', 'effort');
  const protein = req(input, 'protein', '');
  if (
    protein !== undefined &&
    (typeof protein !== 'string' || !RECIPE_PROTEINS.includes(protein as never))
  )
    err(typeof protein === 'string' ? 'unknownValue' : 'badShape', 'protein');

  ingredients(req(input, 'ingredients', ''));
  stepList(req(input, 'steps', ''), 'steps');

  const bimby = get(input, 'bimby');
  if (bimby !== undefined) {
    if (!isObj(bimby)) err('badShape', 'bimby');
    else {
      keysOk(bimby, BIMBY_KEYS, 'bimby');
      stepList(req(bimby, 'steps', 'bimby'), 'bimby.steps');
      times(bimby, 'bimby');
    }
  }
  const notes = get(input, 'notes');
  if (notes !== undefined) text(notes, 'notes', B.text.notes, true);
  const source = get(input, 'source');
  if (source !== undefined) {
    if (!isObj(source)) err('badShape', 'source');
    else {
      keysOk(source, SOURCE_KEYS, 'source');
      text(req(source, 'label', 'source'), 'source.label', B.text.name, false);
      const url = get(source, 'url');
      if (url !== undefined) {
        if (typeof url !== 'string') err('badShape', 'source.url');
        else if (
          !url.startsWith('https://') ||
          len(url) > B.text.url ||
          WS.test(url) ||
          !isPlainText(url)
        )
          err('badUrl', 'source.url');
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };

  function ingredients(v: unknown): void {
    if (!Array.isArray(v)) {
      err('badShape', 'ingredients');
      return;
    }
    if (v.length < B.ingredients.min) err('outOfBounds', 'ingredients', B.ingredients);
    else if (v.length > B.ingredients.max)
      err('tooMany', 'ingredients', { max: B.ingredients.max });
    const keys = new Set<string>();
    v.slice(0, B.ingredients.max).forEach((x: unknown, i) => {
      const p = join('ingredients', i);
      if (!isObj(x)) {
        err('badShape', p);
        return;
      }
      keysOk(x, ING_KEYS, p);
      const key = req(x, 'key', p);
      if (key !== undefined) {
        if (typeof key !== 'string' || !B.slug.test(key)) err('badShape', join(p, 'key'));
        else if (keys.has(key)) err('duplicate', join(p, 'key'));
        else keys.add(key);
      }
      text(req(x, 'name', p), join(p, 'name'), B.text.name, false);

      const unitRaw = req(x, 'unit', p);
      const unit =
        typeof unitRaw === 'string' && INGREDIENT_UNITS.includes(unitRaw as never)
          ? (unitRaw as 'g' | 'ml' | 'unit')
          : undefined;
      if (unitRaw !== undefined && unit === undefined)
        err(typeof unitRaw === 'string' ? 'unknownValue' : 'badShape', join(p, 'unit'));

      const gramsEach = get(x, 'gramsEach');
      let each: number | undefined;
      if (gramsEach !== undefined) {
        each = num(gramsEach, join(p, 'gramsEach'));
        if (each !== undefined && (each < B.gramsEach.min || each > B.gramsEach.max)) {
          err('outOfBounds', join(p, 'gramsEach'), B.gramsEach);
          each = undefined;
        }
      }

      const foodId = get(x, 'foodId');
      let food = undefined as ReturnType<RecipeFoods['get']>;
      if (foodId !== undefined) {
        if (typeof foodId !== 'string') err('badShape', join(p, 'foodId'));
        else {
          food = foods.get(foodId);
          if (food === undefined) err('unknownFoodId', join(p, 'foodId'));
        }
      } else if (get(x, 'contains') === undefined) err('missingContains', join(p, 'contains'));
      if (has(x, 'contains'))
        vocab(get(x, 'contains'), join(p, 'contains'), SENSITIVITIES, SENSITIVITIES.length);

      const qtyRaw = req(x, 'qty', p);
      if (qtyRaw === null) {
        if (food !== undefined && food.category !== 'other')
          warnings.push({ code: 'qbCounted', path: join(p, 'qty') });
        return;
      }
      if (qtyRaw === undefined) return;
      const qty = num(qtyRaw, join(p, 'qty'));
      if (qty === undefined || unit === undefined) return;
      const r = unit === 'unit' ? B.qty.unit : B.qty.mass;
      if (qty <= r.min || qty > r.max) {
        err('outOfBounds', join(p, 'qty'), r);
        return;
      }
      if (unit === 'unit' && qty % B.qty.unit.step !== 0) {
        err('badStep', join(p, 'qty'), { step: B.qty.unit.step });
        return;
      }
      const grams = ingredientGrams(
        {
          qty,
          unit,
          ...(typeof foodId === 'string' ? { foodId } : {}),
          ...(each === undefined ? {} : { gramsEach: each }),
        },
        food,
      );
      if (grams === undefined) {
        if (food !== undefined) err('notConvertible', join(p, 'unit'));
      } else if (grams > B.gramsMax) err('outOfBounds', join(p, 'qty'), { max: B.gramsMax });
    });
  }
}
