/**
 * Recipe form state and its conversion to a recipe document (spec 026c AC6). Pure, no React.
 * Nothing is guessed: doses, times, effort and protein start empty. The server stays the
 * authority; this only builds the document and reports what cannot even be read as a number.
 */
import { EQUIPMENT, RECIPE_TAGS, SENSITIVITIES, normaliseRecipeInput } from '@prato/domain';
import type {
  Equipment,
  Issue,
  IngredientUnit,
  RecipeContent,
  RecipeEffort,
  RecipeProtein,
  RecipeTag,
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
  /** 026h: the server asked for this row's allergens although its name matched the catalog; the choice shows until the name changes. */
  ask?: boolean;
  /** Weight of one unit in grams as typed ('' = none); only sent while the unit is "un.". */
  gramsEach: string;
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
  equipment: Equipment[];
  /** Includes `breakfast` and `snack`, which the form edits as meals (026f AC2). */
  tags: RecipeTag[];
  ingredients: IngredientRow[];
  steps: StepRow[];
  notes: string;
  sourceLabel: string;
  sourceUrl: string;
  /** 026g: "Tem versão Bimby". Off keeps the typed values below but omits `bimby` from the document. */
  bimbyOn: boolean;
  bimbyTotal: string;
  bimbyActive: string;
  /** Step ids `b1…` (field ids `bstep:{id}`). */
  bimbySteps: StepRow[];
}

/** First `iN` not in `used`. */
export function nextIngredientKey(used: readonly string[]): string {
  const taken = new Set(used);
  let n = 1;
  while (taken.has(`i${String(n)}`)) n += 1;
  return `i${String(n)}`;
}

/** First `{prefix}N` not in `used`; `s` for the main steps, `b` for the Bimby ones. */
export function nextStepId(used: readonly string[], prefix = 's'): string {
  const taken = new Set(used);
  let n = 1;
  while (taken.has(`${prefix}${String(n)}`)) n += 1;
  return `${prefix}${String(n)}`;
}

export function emptyIngredientRow(used: readonly string[]): IngredientRow {
  return {
    key: nextIngredientKey(used),
    name: '',
    qty: '',
    unit: 'g',
    choice: 'unset',
    contains: [],
    gramsEach: '',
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
    equipment: [],
    tags: [],
    ingredients: [emptyIngredientRow([])],
    steps: [{ id: 's1', text: '' }],
    notes: '',
    sourceLabel: '',
    sourceUrl: '',
    bimbyOn: false,
    bimbyTotal: '',
    bimbyActive: '',
    bimbySteps: [{ id: 'b1', text: '' }],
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
    equipment: EQUIPMENT.filter((e) => content.equipment.includes(e)),
    tags: RECIPE_TAGS.filter((x) => content.tags.includes(x)),
    ingredients: content.ingredients.map((ing) => {
      const row: IngredientRow = {
        key: ing.key,
        name: ing.name,
        qty: ing.qty === null ? '' : formatEditNumber(ing.qty),
        unit: ing.qty === null ? 'qb' : ing.unit,
        choice: ing.contains === undefined ? 'unset' : ing.contains.length === 0 ? 'none' : 'some',
        contains: ing.contains ? [...ing.contains] : [],
        gramsEach: ing.gramsEach === undefined ? '' : formatEditNumber(ing.gramsEach),
      };
      if (ing.foodId !== undefined) row.foodId = ing.foodId;
      // A stored explicit allergen choice on an unlinked row is never replaced by the catalog silently.
      else if (ing.contains !== undefined) row.ask = true;
      return row;
    }),
    steps: content.steps.map((text, i) => ({ id: `s${String(i + 1)}`, text })),
    notes: content.notes ?? '',
    sourceLabel: content.source?.label ?? '',
    sourceUrl: content.source?.url ?? '',
    bimbyOn: content.bimby !== undefined,
    bimbyTotal: content.bimby ? formatEditNumber(content.bimby.totalMinutes) : '',
    bimbyActive: content.bimby ? formatEditNumber(content.bimby.activeMinutes) : '',
    bimbySteps: content.bimby
      ? content.bimby.steps.map((text, i) => ({ id: `b${String(i + 1)}`, text }))
      : [{ id: 'b1', text: '' }],
  };
}

/** Any edit of the name drops the catalog link for this save: the server re-links the name. */
export function editIngredientName(row: IngredientRow, name: string): IngredientRow {
  const next: IngredientRow = { ...row, name };
  delete next.foodId;
  delete next.ask;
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

/** Swaps the step at `idx` with its neighbour; a no-op at the edges (026f AC7). */
export function moveStep(steps: readonly StepRow[], idx: number, dir: -1 | 1): StepRow[] {
  const to = idx + dir;
  const a = steps[idx];
  const b = steps[to];
  if (a === undefined || b === undefined) return [...steps];
  return steps.map((s, i) => (i === idx ? b : i === to ? a : s));
}

export interface ContentResult {
  content: Record<string, unknown>;
  /** Client-side issues, with paths into `content`. Non-empty means nothing is sent. */
  issues: Issue[];
  /** Row key of `content.ingredients[i]`. */
  ingredientRow: string[];
  /** Unit choice of `content.ingredients[i]`'s row. */
  ingredientUnit: UnitChoice[];
  /** Step id of `content.steps[i]`. */
  stepRow: string[];
  /** Step id of `content.bimby.steps[i]` (empty without a Bimby version). */
  bimbyStepRow: string[];
}

const isBlank = (s: string) => s.trim() === '';
const URL_MAX = 300;

/** Drops blank rows and steps, keeps order, and normalises text like the server will. */
export function toRecipeContent(
  form: RecipeForm,
  /** 026h: rows the catalog answers for; they send only the row's own declared `contains` (non-empty); the catalog adds on the server, never removes. */
  fromCatalog: (row: IngredientRow) => boolean = () => false,
): ContentResult {
  const issues: Issue[] = [];
  const num = (text: string, path: string): number | undefined => {
    if (isBlank(text)) return undefined;
    const n = parseNumber(text);
    if (n === null) issues.push({ code: 'notFinite', path });
    return n ?? undefined;
  };

  const ingredientRow: string[] = [];
  const ingredientUnit: UnitChoice[] = [];
  const ingredients: Record<string, unknown>[] = [];
  for (const row of form.ingredients) {
    if (isBlank(row.name) && isBlank(row.qty) && row.choice === 'unset') continue;
    const i = ingredients.length;
    ingredientRow.push(row.key);
    ingredientUnit.push(row.unit);
    const ing: Record<string, unknown> = { key: row.key, name: row.name };
    if (row.foodId !== undefined) ing.foodId = row.foodId;
    if (row.unit === 'qb') {
      ing.qty = null;
      ing.unit = 'g';
    } else {
      const qty = num(row.qty, `ingredients[${String(i)}].qty`);
      if (qty !== undefined) ing.qty = qty;
      ing.unit = row.unit;
      if (row.unit === 'unit') {
        const each = num(row.gramsEach, `ingredients[${String(i)}].gramsEach`);
        if (each !== undefined) ing.gramsEach = each;
      }
    }
    if (fromCatalog(row)) {
      // Allergens come from the catalog; an explicit non-empty choice is additive (the server
      // unions it with the food's), so declared allergens are never dropped silently.
      const extra =
        row.choice === 'some' ? SENSITIVITIES.filter((s) => row.contains.includes(s)) : [];
      if (extra.length > 0) ing.contains = extra;
    } else if (row.choice === 'none') ing.contains = [];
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

  const bimbyStepRow: string[] = [];
  const bimbySteps: string[] = [];
  if (form.bimbyOn) {
    for (const s of form.bimbySteps) {
      if (isBlank(s.text)) continue;
      bimbyStepRow.push(s.id);
      bimbySteps.push(s.text);
    }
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
  raw.equipment = EQUIPMENT.filter((e) => form.equipment.includes(e));
  if (form.protein !== '') raw.protein = form.protein;
  raw.tags = RECIPE_TAGS.filter((x) => form.tags.includes(x));
  raw.ingredients = ingredients;
  raw.steps = steps;
  if (form.bimbyOn) {
    const bimby: Record<string, unknown> = { steps: bimbySteps };
    const bTotal = num(form.bimbyTotal, 'bimby.totalMinutes');
    if (bTotal !== undefined) bimby.totalMinutes = bTotal;
    const bActive = num(form.bimbyActive, 'bimby.activeMinutes');
    if (bActive !== undefined) bimby.activeMinutes = bActive;
    raw.bimby = bimby;
  }
  if (!isBlank(form.notes)) raw.notes = form.notes;
  if (!isBlank(form.sourceLabel) || !isBlank(form.sourceUrl)) {
    const source: Record<string, unknown> = { label: form.sourceLabel };
    if (!isBlank(form.sourceUrl)) {
      source.url = form.sourceUrl;
      if (form.sourceUrl.trim().length > URL_MAX) {
        issues.push({ code: 'tooLong', path: 'source.url', params: { max: URL_MAX } });
      }
    }
    raw.source = source;
  }

  const content = normaliseRecipeInput(raw) as Record<string, unknown>;
  return { content, issues, ingredientRow, ingredientUnit, stepRow, bimbyStepRow };
}
