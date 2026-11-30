/** The 14 EU 1169/2011 Annex II allergens plus lactose. Order is canonical for derived lists. */
export const SENSITIVITIES = [
  'gluten',
  'crustaceans',
  'eggs',
  'fish',
  'peanuts',
  'soy',
  'milk',
  'nuts',
  'celery',
  'mustard',
  'sesame',
  'sulphites',
  'lupin',
  'molluscs',
  'lactose',
] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

export const SENSITIVITY_LEVELS = ['allergy', 'strict', 'smallOk'] as const;
export type SensitivityLevel = (typeof SENSITIVITY_LEVELS)[number];
