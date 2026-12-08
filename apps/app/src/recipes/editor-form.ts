/**
 * Recipe form state and its conversion to a recipe document (spec 026c AC6). Pure, no React.
 * Nothing is guessed: doses, times, effort and protein start empty. The server stays the
 * authority; this only builds the document and reports what cannot even be read as a number.
 */
import { SENSITIVITIES, normaliseRecipeInput } from '@prato/domain';
import type {
  Issue,
  IngredientUnit,
  RecipeContent,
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
  /** Edit only (026e): the catalog link the recipe was loaded with; dropped on any name edit. */
  foodId?: string;
  /** Edit only (026e): weight per unit, carried while the unit is "un.". */
  gramsEach?: number;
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

/** A number as the form shows it: a `,` decimal and no grouping (`1.5` → "1,5"). */
export function formatEditNumber(n: number): string {
  return String(n).replace('.', ',');
}

/** The form for a stored recipe (026e). Rows keep their stored `key`; steps get ids `s1…sN`. */
export function fromRecipeContent(content: RecipeContent): RecipeForm {
  return {
    name: content.name,
    servings: formatEditNumber(content.servings),
    lunch: content.meals.includes('lunch'),
    dinner: content.meals.includes('dinner'),
    totalMinutes: formatEditNumber(content.totalMinutes),
    activeMinutes: formatEditNumber(content.activeMinutes),
    effort: content.effort,
    protein: content.protein,
    ingredients: content.ingredients.map((ing) => {
      const row: IngredientRow = {
        key: ing.key,
        name: ing.name,
        qty: ing.qty === null ? '' : formatEditNumber(ing.qty),
        unit: ing.qty === null ? 'qb' : ing.unit,
        choice: ing.contains === undefined ? 'unset' : ing.contains.length === 0 ? 'none' : 'some',
        contains: ing.contains ? [...ing.contains] : [],
      };
      if (ing.foodId !== undefined) row.foodId = ing.foodId;
      if (ing.gramsEach !== undefined) row.gramsEach = ing.gramsEach;
      return row;
    }),
    steps: content.steps.map((text, i) => ({ id: `s${String(i + 1)}`, text })),
  };
}

/** Any edit of the name drops the catalog link for this save: the server re-links the name. */
export function editIngredientName(row: IngredientRow, name: string): IngredientRow {
  const next: IngredientRow = { ...row, name };
  delete next.foodId;
  return next;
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
export function toRecipeContent(form: RecipeForm, base?: RecipeContent): ContentResult {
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
    if (row.foodId !== undefined) ing.foodId = row.foodId;
    if (row.unit === 'qb') {
      ing.qty = null;
      ing.unit = 'g';
    } else {
      const qty = num(row.qty, `ingredients[${String(i)}].qty`);
      if (qty !== undefined) ing.qty = qty;
      ing.unit = row.unit;
      if (row.unit === 'unit' && row.gramsEach !== undefined) ing.gramsEach = row.gramsEach;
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
  raw.equipment = base ? [...base.equipment] : [];
  if (form.protein !== '') raw.protein = form.protein;
  raw.tags = base ? [...base.tags] : [];
  raw.ingredients = ingredients;
  raw.steps = steps;
  if (base?.bimby) raw.bimby = structuredClone(base.bimby);
  if (base?.notes !== undefined) raw.notes = base.notes;
  if (base?.source) raw.source = structuredClone(base.source);

  const content = normaliseRecipeInput(raw) as Record<string, unknown>;
  return { content, issues, ingredientRow, stepRow };
}
