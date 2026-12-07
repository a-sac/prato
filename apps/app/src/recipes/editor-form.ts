/**
 * Recipe form state and its conversion to a recipe document (spec 026c AC6). Pure, no React.
 * Nothing is guessed: doses, times, effort and protein start empty. The server stays the
 * authority; this only builds the document and reports what cannot even be read as a number.
 */
import { SENSITIVITIES, normaliseRecipeInput } from '@prato/domain';
import type {
  Issue,
  IngredientUnit,
  RecipeEffort,
  RecipeProtein,
  Sensitivity,
} from '@prato/domain';

export type AllergenChoice = 'unset' | 'none' | 'some';
export type UnitChoice = IngredientUnit | 'qb';

export interface IngredientRow {
  /** The ingredient key in the document; also the row's identity in the form. */
  key: string;
  name: string;
  qty: string;
  unit: UnitChoice;
  choice: AllergenChoice;
  contains: Sensitivity[];
}

export interface StepRow {
  id: string;
  text: string;
}

export interface RecipeForm {
  name: string;
  servings: string;
  lunch: boolean;
  dinner: boolean;
  totalMinutes: string;
  activeMinutes: string;
  effort: RecipeEffort | '';
  protein: RecipeProtein | '';
  ingredients: IngredientRow[];
  steps: StepRow[];
}

/** First `iN` not in `used`. */
export function nextIngredientKey(used: readonly string[]): string {
  const taken = new Set(used);
  let n = 1;
  while (taken.has(`i${String(n)}`)) n += 1;
  return `i${String(n)}`;
}

export function nextStepId(used: readonly string[]): string {
  const taken = new Set(used);
  let n = 1;
  while (taken.has(`s${String(n)}`)) n += 1;
  return `s${String(n)}`;
}

export function emptyIngredientRow(used: readonly string[]): IngredientRow {
  return {
    key: nextIngredientKey(used),
    name: '',
    qty: '',
    unit: 'g',
    choice: 'unset',
    contains: [],
  };
}

export function emptyRecipeForm(): RecipeForm {
  return {
    name: '',
    servings: '',
    lunch: true,
    dinner: true,
    totalMinutes: '',
    activeMinutes: '',
    effort: '',
    protein: '',
    ingredients: [emptyIngredientRow([])],
    steps: [{ id: 's1', text: '' }],
  };
}

const NUMBER = /^\d+(?:[.,]\d+)?$/;
const THOUSANDS = /^\d{1,3}\.\d{3}$/;

/**
 * One `,` or `.` as the decimal separator. `1.000` (a dot and exactly three digits) is ambiguous
 * and refused. Anything else non-numeric is `null`; never `NaN`.
 */
export function parseNumber(text: string): number | null {
  const s = text.trim();
  if (!NUMBER.test(s) || THOUSANDS.test(s)) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export interface ContentResult {
  content: Record<string, unknown>;
  /** Client-side issues, with paths into `content`. Non-empty means nothing is sent. */
  issues: Issue[];
  /** Row key of `content.ingredients[i]`. */
  ingredientRow: string[];
  /** Step id of `content.steps[i]`. */
  stepRow: string[];
}

const isBlank = (s: string) => s.trim() === '';

/** Drops blank rows and steps, keeps order, and normalises text like the server will. */
export function toRecipeContent(form: RecipeForm): ContentResult {
  const issues: Issue[] = [];
  const num = (text: string, path: string): number | undefined => {
    if (isBlank(text)) return undefined;
    const n = parseNumber(text);
    if (n === null) issues.push({ code: 'notFinite', path });
    return n ?? undefined;
  };

  const ingredientRow: string[] = [];
  const ingredients: Record<string, unknown>[] = [];
  for (const row of form.ingredients) {
    if (isBlank(row.name) && isBlank(row.qty) && row.choice === 'unset') continue;
    const i = ingredients.length;
    ingredientRow.push(row.key);
    const ing: Record<string, unknown> = { key: row.key, name: row.name };
    if (row.unit === 'qb') {
      ing.qty = null;
      ing.unit = 'g';
    } else {
      const qty = num(row.qty, `ingredients[${String(i)}].qty`);
      if (qty !== undefined) ing.qty = qty;
      ing.unit = row.unit;
    }
    if (row.choice === 'none') ing.contains = [];
    else if (row.choice === 'some') {
      const chosen = SENSITIVITIES.filter((s) => row.contains.includes(s));
      if (chosen.length === 0) {
        issues.push({ code: 'blank', path: `ingredients[${String(i)}].contains` });
      } else ing.contains = chosen;
    }
    ingredients.push(ing);
  }

  const stepRow: string[] = [];
  const steps: string[] = [];
  for (const s of form.steps) {
    if (isBlank(s.text)) continue;
    stepRow.push(s.id);
    steps.push(s.text);
  }

  const raw: Record<string, unknown> = { v: 1, name: form.name };
  const servings = num(form.servings, 'servings');
  if (servings !== undefined) raw.servings = servings;
  raw.meals = [...(form.lunch ? ['lunch'] : []), ...(form.dinner ? ['dinner'] : [])];
  const total = num(form.totalMinutes, 'totalMinutes');
  if (total !== undefined) raw.totalMinutes = total;
  const active = num(form.activeMinutes, 'activeMinutes');
  if (active !== undefined) raw.activeMinutes = active;
  if (form.effort !== '') raw.effort = form.effort;
  raw.equipment = [];
  if (form.protein !== '') raw.protein = form.protein;
  raw.tags = [];
  raw.ingredients = ingredients;
  raw.steps = steps;

  const content = normaliseRecipeInput(raw) as Record<string, unknown>;
  return { content, issues, ingredientRow, stepRow };
}
