import type { Equipment, Meal } from '../context/types';
import type { ExchangeCategory } from '../foods/types';
import type { Sensitivity } from '../sensitivities';

export const RECIPE_PROTEINS = [
  'fish',
  'seafood',
  'poultry',
  'redMeat',
  'pork',
  'eggs',
  'legumes',
  'dairy',
  'none',
] as const;
export type RecipeProtein = (typeof RECIPE_PROTEINS)[number];

/** Slugs usable as plan count-rule subjects. Protein tags are derived from `protein`, never stored. */
export const RECIPE_TAGS = [
  'packable',
  'freezes',
  'batch',
  'breakfast',
  'snack',
  'soup',
  'salad',
  'pasta',
  'rice',
  'oven-baked',
  'grilled',
  'stewed',
  'fried',
  'raw',
  'vegetarian',
  'vegan',
  'spicy',
  'dessert',
] as const;
export type RecipeTag = (typeof RECIPE_TAGS)[number];

/** The tag lunch-box cells require (030). */
export const PACKABLE_TAG = 'packable' satisfies RecipeTag;

/** The tag a leftover kept beyond the fridge days needs (032a, frozen up to `FROZEN_MAX_DAYS`). */
export const FREEZES_TAG = 'freezes' satisfies RecipeTag;

/** Tags derived from `protein` (reserved: never stored). */
export const DERIVED_PROTEIN_TAGS = [
  'fish',
  'seafood',
  'poultry',
  'red-meat',
  'pork',
  'eggs',
  'legumes',
  'dairy',
] as const;

export const RECIPE_EFFORTS = ['easy', 'medium', 'involved'] as const;
export type RecipeEffort = (typeof RECIPE_EFFORTS)[number];

export const INGREDIENT_UNITS = ['g', 'ml', 'unit'] as const;
export type IngredientUnit = (typeof INGREDIENT_UNITS)[number];

export interface Ingredient {
  readonly key: string;
  readonly name: string;
  /** `null` = "q.b." (as needed). */
  readonly qty: number | null;
  readonly unit: IngredientUnit;
  readonly foodId?: string;
  readonly gramsEach?: number;
  readonly contains?: readonly Sensitivity[];
}

export interface RecipeContent {
  readonly v: 1;
  readonly name: string;
  readonly servings: number;
  readonly meals: readonly Meal[];
  readonly totalMinutes: number;
  readonly activeMinutes: number;
  readonly effort: RecipeEffort;
  readonly equipment: readonly Equipment[];
  readonly protein: RecipeProtein;
  readonly tags: readonly RecipeTag[];
  readonly ingredients: readonly Ingredient[];
  readonly steps: readonly string[];
  readonly bimby?: {
    readonly steps: readonly string[];
    readonly totalMinutes: number;
    readonly activeMinutes: number;
  };
  readonly notes?: string;
  readonly source?: { readonly label: string; readonly url?: string };
}

export interface RecipeFood {
  readonly category: ExchangeCategory;
  readonly densityGPerMl?: number;
  readonly contains: readonly Sensitivity[];
}
export type RecipeFoods = ReadonlyMap<string, RecipeFood>;

/** What the planner (030) sees of a recipe. `known` = in the household repertoire. */
export interface PlannerRecipe {
  readonly id: string;
  readonly known: boolean;
  readonly meals: readonly Meal[];
  readonly totalMinutes: number;
  readonly activeMinutes: number;
  readonly equipment: readonly Equipment[];
  readonly contains: readonly Sensitivity[];
  readonly tags: readonly string[];
  readonly protein: RecipeProtein;
  readonly servings: number;
  readonly ingredients: readonly {
    readonly key: string;
    readonly foodId?: string;
    readonly grams?: number;
  }[];
}
