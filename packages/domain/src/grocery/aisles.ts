/** Supermarket aisles in typical walking order (ADR-086). Keys are English; labels live in the catalog. */
export const AISLES = [
  'produce',
  'bakery',
  'butcher',
  'fishmonger',
  'deli',
  'dairy',
  'dryGoods',
  'frozen',
  'drinks',
  'household',
  'personalCare',
  'other',
] as const;

export type Aisle = (typeof AISLES)[number];

export function aisleIndex(a: Aisle): number {
  return AISLES.indexOf(a);
}
