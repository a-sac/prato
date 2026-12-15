import type { Meal } from '../context/types';
import type { IsoDate } from '../dates';
import type { Result } from '../result';
import { isPlainText } from '../text';
import { PREF_SCALES } from './bounds';
import type { ServedPart } from './cook';

/** 036 limits. Changing one needs an ADR. */
export const GUEST_BOUNDS = {
  /** Adults plus children at one meal. */
  maxPerMeal: 10,
  /** One child counts as this many doses. */
  childScale: 0.5,
  labelMax: 40,
  /** Entries in one week doc (7 days, lunch and dinner). */
  maxEntries: 14,
} as const;

export const GUEST_ISSUE_CODES = ['badShape', 'badStep', 'outOfBounds', 'badText'] as const;
export type GuestIssueCode = (typeof GUEST_ISSUE_CODES)[number];

/** What a write carries: counts, the adults' portion and an optional note. No member, no name. */
export interface GuestsInput {
  readonly adults: number;
  readonly children: number;
  /** Doses of each adult (`PREF_SCALES`). */
  readonly scale: number;
  readonly label: string | null;
}

/** Guests at one meal (household data, anonymous). */
export interface MealGuests extends GuestsInput {
  readonly date: IsoDate;
  readonly meal: Meal;
}

const KEYS = ['adults', 'children', 'scale', 'label'] as const;

type Parsed = Result<GuestsInput | null, 'INVALID_GUESTS', GuestIssueCode>;
const fail = (code: GuestIssueCode, path: string): Parsed => ({
  ok: false,
  error: 'INVALID_GUESTS',
  issues: [{ code, path }],
});

/**
 * Strict, total write-side check (036 AC2): exactly `{ adults, children, scale, label }`. A sum of
 * 0 is `null` (remove). The label is trimmed; an empty one is `null`.
 */
export function parseGuests(input: unknown): Parsed {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return fail('badShape', '');
  const o = input as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== KEYS.length || !KEYS.every((k) => keys.includes(k)))
    return fail('badShape', '');
  for (const k of ['adults', 'children'] as const)
    if (typeof o[k] !== 'number' || !Number.isInteger(o[k])) return fail('badShape', k);
  if (typeof o.scale !== 'number' || !Number.isFinite(o.scale)) return fail('badShape', 'scale');
  const adults = o.adults as number;
  const children = o.children as number;
  const max = GUEST_BOUNDS.maxPerMeal;
  if (adults < 0 || adults > max) return fail('outOfBounds', 'adults');
  if (children < 0 || children > max) return fail('outOfBounds', 'children');
  if (!PREF_SCALES.includes(o.scale)) return fail('badStep', 'scale');
  let label: string | null = null;
  if (o.label !== null) {
    if (typeof o.label !== 'string') return fail('badText', 'label');
    const t = o.label.trim();
    if (!isPlainText(o.label) || Array.from(t).length > GUEST_BOUNDS.labelMax)
      return fail('badText', 'label');
    label = t === '' ? null : t;
  }
  if (adults + children > max) return fail('outOfBounds', '');
  if (adults + children === 0) return { ok: true, value: null };
  return { ok: true, value: { adults, children, scale: o.scale, label } };
}

/** Served parts of the guests: each adult at `scale`, each child at half a dose; no components. */
export function guestParts(g: Pick<GuestsInput, 'adults' | 'children' | 'scale'>): ServedPart[] {
  return [
    ...Array.from({ length: g.adults }, () => ({ scale: g.scale, components: [] })),
    ...Array.from({ length: g.children }, () => ({
      scale: GUEST_BOUNDS.childScale,
      components: [],
    })),
  ];
}

/** Total doses of the guests. */
export const guestTotal = (g: Pick<GuestsInput, 'adults' | 'children' | 'scale'>): number =>
  g.adults * g.scale + g.children * GUEST_BOUNDS.childScale;
