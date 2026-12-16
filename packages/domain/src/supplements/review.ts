import { isIsoDate } from '../dates';
import type { Issue, Result } from '../result';
import {
  matchedBy,
  SENSITIVITIES,
  SENSITIVITY_LEVELS,
  type Sensitivity,
  type SensitivityLevel,
} from '../sensitivities';
import { isPlainText } from '../text';
import type { Supplement, SupplementSpec } from './types';
import { supplementKey } from './validate';

export const REVIEW_CATEGORY_IDS = [
  'iron', 'vitaminA', 'vitaminD', 'vitaminE', 'vitaminK', 'zinc', 'selenium', 'magnesium',
  'stimulant', 'weightLoss', 'hormonal', 'herbalInteraction',
] as const; // prettier-ignore
export type ReviewCategoryId = (typeof REVIEW_CATEGORY_IDS)[number];

export const SOURCE_HOSTS = [
  'efsa.europa.eu', 'ema.europa.eu', 'dgav.pt', 'dgs.pt', 'sns.gov.pt', 'infarmed.pt',
  'wada-ama.org', 'eur-lex.europa.eu', 'who.int', 'www.gov.br',
] as const; // prettier-ignore

export const REVIEW_ISSUE_CODES = [
  'badShape',
  'unknownKey',
  'unknownValue',
  'missingCategory',
  'duplicate',
  'unknownSource',
  'badUrl',
  'blank',
  'tooLong',
  'badText',
  'outOfBounds',
] as const;
export type ReviewIssueCode = (typeof REVIEW_ISSUE_CODES)[number];

export const REVIEW_DOSE_UNITS = ['mcg', 'mg', 'g', 'IU'] as const;
type ReviewDoseUnit = (typeof REVIEW_DOSE_UNITS)[number];

export interface ReviewSource {
  readonly id: string;
  readonly publisher: string;
  readonly title: string;
  readonly url: string;
}
export interface ReviewThreshold {
  readonly amount: number;
  readonly unit: ReviewDoseUnit;
}
export interface ReviewCategory {
  readonly id: ReviewCategoryId;
  readonly name: string;
  readonly aliases: readonly string[];
  /** Each phrase contains one of the aliases; it hides only the alias occurrences it covers. */
  readonly unless?: readonly string[];
  readonly doseAbove?: readonly ReviewThreshold[];
  readonly sources: readonly string[];
  readonly rationale: string;
}
/** Allergen hints have no exceptions: they always fail safe. */
export interface ReviewIngredient {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly contains: readonly Sensitivity[];
  readonly sources: readonly string[];
}
export interface ReviewFreeFrom {
  readonly phrase: string;
  readonly removes: readonly Sensitivity[];
}
export interface ReviewContent {
  readonly version: number;
  readonly reviewedOn: string;
  readonly sources: readonly ReviewSource[];
  readonly categories: readonly ReviewCategory[];
  readonly ingredients: readonly ReviewIngredient[];
  readonly freeFrom: readonly ReviewFreeFrom[];
}

const LIM = {
  alias: 40,
  id: 40,
  name: 80,
  publisher: 60,
  title: 200,
  url: 300,
  rationale: 400,
  aliases: 40,
  unless: 20,
  list: 100,
} as const;

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const get = (o: Obj, k: string): unknown => (has(o, k) ? o[k] : undefined);
const len = (s: string): number => Array.from(s).length;

/** Start offsets of every whole-word occurrence of `key` in a space-padded name key. */
const occurrences = (padded: string, key: string): number[] => {
  const out: number[] = [];
  const needle = ` ${key} `;
  for (let i = padded.indexOf(needle); i !== -1; i = padded.indexOf(needle, i + 1)) out.push(i);
  return out;
};
const phraseIn = (padded: string, key: string): boolean => padded.includes(` ${key} `);

/** Total: never throws. Issues carry codes and paths only, never the offending text. */
export function validateReviewContent(
  x: unknown,
): Result<ReviewContent, 'invalid', ReviewIssueCode> {
  const issues: Issue<ReviewIssueCode>[] = [];
  const err = (code: ReviewIssueCode, path: string): void => {
    issues.push({ code, path });
  };
  const keysOk = (o: Obj, allowed: readonly string[], p: string): void => {
    if (Object.keys(o).some((k) => !allowed.includes(k))) err('unknownKey', p);
  };
  const text = (v: unknown, p: string, max: number): v is string => {
    if (typeof v !== 'string') err('badShape', p);
    else if (!isPlainText(v)) err('badText', p);
    else if (v.trim() === '') err('blank', p);
    else if (len(v) > max) err('tooLong', p);
    else return true;
    return false;
  };
  const arr = (v: unknown, p: string, max: number, min = 1): v is readonly unknown[] => {
    if (!Array.isArray(v)) {
      err('badShape', p);
      return false;
    }
    if (v.length < min || v.length > max) {
      err('outOfBounds', p);
      return false;
    }
    return true;
  };
  /** Alias-like phrases: 1-40 chars, plain text, non-empty key, unique keys within the list. */
  const phrases = (v: unknown, p: string, max: number, min: number): void => {
    if (!arr(v, p, max, min)) return;
    const seen = new Set<string>();
    v.forEach((a, i) => {
      const ap = `${p}[${String(i)}]`;
      if (!text(a, ap, LIM.alias)) return;
      const k = supplementKey(a);
      if (k === '') err('blank', ap);
      else if (seen.has(k)) err('duplicate', ap);
      seen.add(k);
    });
  };
  const sens = (v: unknown, p: string): void => {
    if (!arr(v, p, SENSITIVITIES.length)) return;
    const seen = new Set<unknown>();
    v.forEach((s, i) => {
      const sp = `${p}[${String(i)}]`;
      if (typeof s !== 'string') err('badShape', sp);
      else if (!(SENSITIVITIES as readonly string[]).includes(s)) err('unknownValue', sp);
      else if (seen.has(s)) err('duplicate', sp);
      seen.add(s);
    });
  };

  if (!isObj(x)) return { ok: false, error: 'invalid', issues: [{ code: 'badShape', path: '' }] };
  keysOk(x, ['version', 'reviewedOn', 'sources', 'categories', 'ingredients', 'freeFrom'], '');

  const version = get(x, 'version');
  if (typeof version !== 'number') err('badShape', 'version');
  else if (!Number.isInteger(version) || version < 1) err('outOfBounds', 'version');
  const on = get(x, 'reviewedOn');
  if (typeof on !== 'string') err('badShape', 'reviewedOn');
  else if (!isIsoDate(on)) err('badText', 'reviewedOn');

  const sourceIds = new Set<string>();
  const srcs = get(x, 'sources');
  if (arr(srcs, 'sources', LIM.list))
    srcs.forEach((s, i) => {
      const p = `sources[${String(i)}]`;
      if (!isObj(s)) {
        err('badShape', p);
        return;
      }
      keysOk(s, ['id', 'publisher', 'title', 'url'], p);
      const id = get(s, 'id');
      if (text(id, `${p}.id`, LIM.id)) {
        if (sourceIds.has(id)) err('duplicate', `${p}.id`);
        sourceIds.add(id);
      }
      text(get(s, 'publisher'), `${p}.publisher`, LIM.publisher);
      text(get(s, 'title'), `${p}.title`, LIM.title);
      const url = get(s, 'url');
      if (text(url, `${p}.url`, LIM.url)) {
        const m = /^https:\/\/([a-z0-9.-]+)(?::\d+)?(?:[/?#]\S*)?$/i.exec(url);
        const host = m?.[1]?.toLowerCase() ?? '';
        const ok = (SOURCE_HOSTS as readonly string[]).some(
          (h) => host === h || host.endsWith(`.${h}`),
        );
        if (!ok) err('badUrl', `${p}.url`);
      }
    });

  /** An `unless` phrase must contain one of the entry's aliases, or it could hide nothing. */
  const unlessQualifies = (v: unknown, aliases: unknown, p: string): void => {
    if (!Array.isArray(v) || !Array.isArray(aliases)) return;
    const al = aliases.filter((a): a is string => typeof a === 'string').map(supplementKey);
    v.forEach((u, i) => {
      if (typeof u !== 'string') return;
      const padded = ` ${supplementKey(u)} `;
      if (!al.some((a) => a !== '' && phraseIn(padded, a)))
        err('unknownValue', `${p}[${String(i)}]`);
    });
  };
  const citations = (v: unknown, p: string): void => {
    if (!arr(v, p, LIM.list)) return;
    v.forEach((s, i) => {
      if (typeof s !== 'string') err('badShape', `${p}[${String(i)}]`);
      else if (!sourceIds.has(s)) err('unknownSource', `${p}[${String(i)}]`);
    });
  };

  const seenCats = new Set<string>();
  const cats = get(x, 'categories');
  if (arr(cats, 'categories', REVIEW_CATEGORY_IDS.length))
    cats.forEach((c, i) => {
      const p = `categories[${String(i)}]`;
      if (!isObj(c)) {
        err('badShape', p);
        return;
      }
      keysOk(c, ['id', 'name', 'aliases', 'unless', 'doseAbove', 'sources', 'rationale'], p);
      const id = get(c, 'id');
      if (typeof id !== 'string') err('badShape', `${p}.id`);
      else if (!(REVIEW_CATEGORY_IDS as readonly string[]).includes(id))
        err('unknownValue', `${p}.id`);
      else if (seenCats.has(id)) err('duplicate', `${p}.id`);
      else seenCats.add(id);
      text(get(c, 'name'), `${p}.name`, LIM.name);
      phrases(get(c, 'aliases'), `${p}.aliases`, LIM.aliases, 1);
      const unless = get(c, 'unless');
      if (unless !== undefined) {
        phrases(unless, `${p}.unless`, LIM.unless, 1);
        unlessQualifies(unless, get(c, 'aliases'), `${p}.unless`);
      }
      citations(get(c, 'sources'), `${p}.sources`);
      text(get(c, 'rationale'), `${p}.rationale`, LIM.rationale);
      const d = get(c, 'doseAbove');
      if (d !== undefined && arr(d, `${p}.doseAbove`, 2)) {
        const kinds = new Set<string>();
        d.forEach((t, j) => {
          const tp = `${p}.doseAbove[${String(j)}]`;
          if (!isObj(t)) {
            err('badShape', tp);
            return;
          }
          keysOk(t, ['amount', 'unit'], tp);
          const unit = get(t, 'unit');
          const amount = get(t, 'amount');
          if (typeof unit !== 'string') err('badShape', `${tp}.unit`);
          else if (!(REVIEW_DOSE_UNITS as readonly string[]).includes(unit))
            err('unknownValue', `${tp}.unit`);
          else {
            const kind = unit === 'IU' ? 'IU' : 'mass';
            if (kinds.has(kind)) err('duplicate', `${tp}.unit`);
            kinds.add(kind);
          }
          if (typeof amount !== 'number') err('badShape', `${tp}.amount`);
          else if (!Number.isFinite(amount) || amount <= 0) err('outOfBounds', `${tp}.amount`);
        });
      }
    });
  for (const id of REVIEW_CATEGORY_IDS) if (!seenCats.has(id)) err('missingCategory', 'categories');

  const seenIng = new Set<string>();
  const ings = get(x, 'ingredients');
  if (arr(ings, 'ingredients', LIM.list))
    ings.forEach((g, i) => {
      const p = `ingredients[${String(i)}]`;
      if (!isObj(g)) {
        err('badShape', p);
        return;
      }
      keysOk(g, ['id', 'aliases', 'contains', 'sources'], p);
      const id = get(g, 'id');
      if (text(id, `${p}.id`, LIM.id)) {
        if (seenIng.has(id)) err('duplicate', `${p}.id`);
        seenIng.add(id);
      }
      phrases(get(g, 'aliases'), `${p}.aliases`, LIM.aliases, 1);
      sens(get(g, 'contains'), `${p}.contains`);
      citations(get(g, 'sources'), `${p}.sources`);
    });

  const seenFree = new Set<string>();
  const free = get(x, 'freeFrom');
  if (arr(free, 'freeFrom', LIM.list, 0))
    free.forEach((f, i) => {
      const p = `freeFrom[${String(i)}]`;
      if (!isObj(f)) {
        err('badShape', p);
        return;
      }
      keysOk(f, ['phrase', 'removes'], p);
      const ph = get(f, 'phrase');
      if (text(ph, `${p}.phrase`, LIM.alias)) {
        const k = supplementKey(ph);
        if (k === '') err('blank', `${p}.phrase`);
        else if (seenFree.has(k)) err('duplicate', `${p}.phrase`);
        seenFree.add(k);
      }
      sens(get(f, 'removes'), `${p}.removes`);
    });

  return issues.length > 0
    ? { ok: false, error: 'invalid', issues }
    : { ok: true, value: x as unknown as ReviewContent };
}

interface PreparedCategory {
  readonly id: ReviewCategoryId;
  readonly aliases: readonly string[];
  readonly unless: readonly string[];
  /** Thresholds in mcg and IU; null when the category has none of that kind. */
  readonly gate: { readonly mcg: number | null; readonly iu: number | null } | null;
}
interface PreparedIngredient {
  readonly aliases: readonly string[];
  readonly contains: readonly Sensitivity[];
}
export interface PreparedReview {
  readonly categories: readonly PreparedCategory[];
  readonly ingredients: readonly PreparedIngredient[];
  readonly freeFrom: readonly {
    readonly phrase: string;
    readonly removes: readonly Sensitivity[];
  }[];
}

const MASS_TO_MCG = { mcg: 1, mg: 1e3, g: 1e6 } as const;
const keys = (l: readonly string[] | undefined): string[] => (l ?? []).map(supplementKey);

/** Normalises alias keys once; matching is then linear in the aliases per item. */
export function prepareReview(content: ReviewContent): PreparedReview {
  const gate = (c: ReviewCategory): PreparedCategory['gate'] => {
    if (!c.doseAbove) return null;
    let mcg: number | null = null;
    let iu: number | null = null;
    for (const t of c.doseAbove) {
      if (t.unit === 'IU') iu = t.amount;
      else mcg = t.amount * MASS_TO_MCG[t.unit];
    }
    return { mcg, iu };
  };
  return {
    categories: content.categories.map((c) => ({
      id: c.id,
      aliases: keys(c.aliases),
      unless: keys(c.unless),
      gate: gate(c),
    })),
    ingredients: content.ingredients.map((g) => ({
      aliases: keys(g.aliases),
      contains: g.contains,
    })),
    freeFrom: content.freeFrom.map((f) => ({
      phrase: supplementKey(f.phrase),
      removes: f.removes,
    })),
  };
}

/**
 * Some alias occurs outside every `unless` occurrence. An `unless` phrase qualifies only the alias
 * occurrences inside it ("sem cafeina" hides that "cafeina", not "guarana" elsewhere in the name).
 */
const categoryMatches = (padded: string, c: PreparedCategory): boolean => {
  const spans = c.unless.flatMap((u) =>
    occurrences(padded, u).map((s) => [s, s + u.length + 2] as const),
  );
  return c.aliases.some((a) =>
    occurrences(padded, a).some(
      (s) => !spans.some(([from, to]) => from <= s && s + a.length + 2 <= to),
    ),
  );
};

const doseOk = (gate: PreparedCategory['gate'], dose: SupplementSpec['dose']): boolean => {
  if (gate === null) return true;
  if (!dose) return false;
  if (dose.unit === 'IU') return gate.iu !== null && dose.amount > gate.iu;
  if (dose.unit === 'mcg' || dose.unit === 'mg' || dose.unit === 'g') {
    if (gate.mcg === null) return false;
    const mcg = dose.amount * MASS_TO_MCG[dose.unit];
    return mcg - gate.mcg > gate.mcg * 1e-12;
  }
  return false;
};

/** Category ids whose general review note applies; always empty unless the item is self-chosen. */
export function reviewCategories(
  supplement: Pick<Supplement, 'spec' | 'source'>,
  prepared: PreparedReview,
): ReviewCategoryId[] {
  if (supplement.source !== 'self') return [];
  const padded = ` ${supplementKey(supplement.spec.name)} `;
  const hit = new Set<ReviewCategoryId>();
  for (const c of prepared.categories)
    if (categoryMatches(padded, c) && doseOk(c.gate, supplement.spec.dose)) hit.add(c.id);
  return REVIEW_CATEGORY_IDS.filter((id) => hit.has(id));
}

export interface SensitivityConflict {
  readonly sensitivity: Sensitivity;
  readonly level: SensitivityLevel;
}

/**
 * Sensitivities the name may touch ("may contain"), for every source. Name only, never notes.
 * Fails safe: no `unless` phrase applies here, so extra words never hide an allergen alias.
 */
export function sensitivityConflicts(
  spec: Pick<SupplementSpec, 'name'>,
  prepared: PreparedReview,
  sensitivities: readonly { readonly id: Sensitivity; readonly level: SensitivityLevel }[],
): SensitivityConflict[] {
  if (sensitivities.length === 0) return [];
  const padded = ` ${supplementKey(spec.name)} `;
  const contained = new Set<Sensitivity>();
  for (const g of prepared.ingredients)
    if (g.aliases.some((a) => phraseIn(padded, a))) g.contains.forEach((s) => contained.add(s));
  const removed = new Set<Sensitivity>();
  for (const f of prepared.freeFrom)
    if (phraseIn(padded, f.phrase)) f.removes.forEach((s) => removed.add(s));
  removed.forEach((s) => contained.delete(s));

  const levelOf = new Map<Sensitivity, SensitivityLevel>();
  for (const s of sensitivities) {
    const cur = levelOf.get(s.id);
    if (!cur || SENSITIVITY_LEVELS.indexOf(s.level) < SENSITIVITY_LEVELS.indexOf(cur))
      levelOf.set(s.id, s.level);
  }
  const out: SensitivityConflict[] = [];
  for (const id of SENSITIVITIES) {
    const level = levelOf.get(id);
    if (!level) continue;
    const viaMilkRemoved = id === 'lactose' && removed.has('lactose');
    const hit = matchedBy(id).some((m) => contained.has(m) && !(viaMilkRemoved && m === 'milk'));
    if (hit) out.push({ sensitivity: id, level });
  }
  return out;
}

export interface SupplementReview {
  readonly categories: ReviewCategoryId[];
  readonly conflicts: SensitivityConflict[];
}

export function supplementReview(
  s: Pick<Supplement, 'spec' | 'source'>,
  prepared: PreparedReview,
  sensitivities: readonly { readonly id: Sensitivity; readonly level: SensitivityLevel }[],
): SupplementReview {
  return {
    categories: reviewCategories(s, prepared),
    conflicts: sensitivityConflicts(s.spec, prepared, sensitivities),
  };
}
