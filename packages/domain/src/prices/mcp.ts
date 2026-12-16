/**
 * Pure side of the `prices` MCP tool (spec 063): the current list's week, the byte-bounded brief
 * renderers for `estimate`, `stale` and `record`, and the parser of one price Claude sends. Names
 * (stores, products) are household data: rendered through `escapeTags`, never as instructions.
 */
import { addDays, daysBetween, isIsoDate, weekStart, type IsoDate } from '../dates';
import { PRODUCT_BOUNDS } from '../grocery/bounds';
import type { ListItem } from '../grocery/list';
import type { ItemKey } from '../grocery/types';
import { escapeTags } from '../recipes/mcp-digest';
import type { IngredientUnit } from '../recipes/types';
import type { Issue, Result } from '../result';
import { utf8Bytes } from '../utf8';
import { basketLines, type BasketSummary } from './basket';
import { PRICE_BOUNDS } from './bounds';
import { displayRange } from './display';
import { STALE_LIMIT, type RecheckCandidate, type RecheckPack } from './recheck';

/** Rendered brief budget in bytes (ADR-078): ≤ 610 bytes is ≤ 793 tokens by construction. */
export const PRICES_BRIEF_BYTES = 610;
export const STORE_NAME_MAX = 40;

const render = (body: unknown): string => escapeTags(JSON.stringify(body));

/** The week the current list is for: this week if it has lines to price, else next week's, else null. */
export function basketWeek(items: readonly ListItem[], today: IsoDate): IsoDate | null {
  const thisStart = weekStart(today);
  if (basketLines(items, thisStart, today).length > 0) return thisStart;
  const next = addDays(thisStart, 7);
  return basketLines(items, next, today).length > 0 ? next : null;
}

// ---- pack text --------------------------------------------------------------------------------

export interface PackText {
  readonly unit: IngredientUnit;
  readonly size: number;
}

const PACK_RE = /^(\d{1,7})(?:[.,](\d{1,3}))? ?(kg|g|ml|cl|l|un)$/;
const MAX_PACK_TEXT = 24;

/**
 * "500 g", "1,5 l", "6 un" (comma or dot decimals; g, kg, ml, cl, l, un) to a pack size in g, ml
 * or units, or `null`. kg is converted to g, l and cl to ml. Exact (no float scaling).
 */
export function parsePackText(text: unknown): PackText | null {
  if (typeof text !== 'string' || text.length > MAX_PACK_TEXT) return null;
  const m = PACK_RE.exec(text.trim().toLowerCase());
  const whole = m?.[1];
  const unitText = m?.[3];
  if (whole === undefined || unitText === undefined) return null;
  const frac = m?.[2] ?? '';
  let unit: IngredientUnit;
  let shift: number;
  if (unitText === 'kg' || unitText === 'l') {
    unit = unitText === 'kg' ? 'g' : 'ml';
    shift = 3;
  } else if (unitText === 'cl') {
    unit = 'ml';
    shift = 1;
  } else {
    unit = unitText === 'un' ? 'unit' : (unitText as 'g' | 'ml');
    shift = 0;
  }
  if (unit === 'unit' && frac !== '') return null;
  const places = shift === 0 ? 2 : shift;
  if (frac.length > places) return null;
  // kg and l (×1000) and cl (×10) are scaled on the digits, so there is no float error.
  const size =
    shift === 0 ? Number(`${whole}.${frac || '0'}`) : Number(whole + frac.padEnd(shift, '0'));
  const r = unit === 'unit' ? PRICE_BOUNDS.pack.unit : PRICE_BOUNDS.pack.mass;
  if (!Number.isFinite(size) || size < r.min || size > r.max) return null;
  return { unit, size };
}

const decimal = (n: number): string => String(n).replace('.', ',');

/** The pack as people write it: "500 g", "1 l", "6 un", "1,5 kg"; "kg", "l", "un" for a loose item. */
export function packText(pack: RecheckPack): string {
  if (pack.loose) return pack.unit === 'g' ? 'kg' : pack.unit === 'ml' ? 'l' : 'un';
  if (pack.unit === 'unit') return `${decimal(pack.size)} un`;
  const big = pack.unit === 'g' ? 'kg' : 'l';
  return pack.size % 1000 === 0
    ? `${String(pack.size / 1000)} ${big}`
    : `${decimal(pack.size)} ${pack.unit}`;
}

// ---- record input -----------------------------------------------------------------------------

/** What `record` takes per price; returned with any `badShape` or `unknownKey` issue. */
export const PRICE_RECORD_SHAPE =
  '{store,product,cents:int 1-100000,pack:"500 g"|"1,5 l"|"6 un" (g,kg,ml,cl,l,un) or loose:true,on?:"YYYY-MM-DD",promoUntil?,promoMinPacks?:1-10,confirm?:true}';

export type RecordIssueCode =
  | 'badShape'
  | 'unknownKey'
  | 'badName'
  | 'badPrice'
  | 'badPack'
  | 'badDate'
  | 'futureDate'
  | 'tooOld'
  | 'badPromo';

export type RecordOrigin = 'user' | 'web';

export interface RecordItem {
  readonly store: string;
  readonly product: string;
  readonly cents: number;
  /** `null` for a loose item: its unit is the product's. */
  readonly pack: PackText | null;
  readonly loose: boolean;
  readonly observedOn: IsoDate;
  readonly promoUntil: IsoDate | null;
  readonly promoMinPacks: number | null;
  readonly confirm: boolean;
}

const RECORD_KEYS = [
  'store',
  'product',
  'cents',
  'pack',
  'loose',
  'on',
  'promoUntil',
  'promoMinPacks',
  'confirm',
] as const;

const textOk = (v: string, max: number): boolean => {
  const t = v.trim();
  return t.length >= 1 && t.length <= max && /[\p{L}\p{N}]/u.test(t);
};

/** Total: any input yields a `Result`, never a throw. `web` prices must be at most 7 days old. */
export function parseRecordItem(
  input: unknown,
  opts: { readonly origin: RecordOrigin; readonly today: IsoDate },
): Result<RecordItem, 'invalid', RecordIssueCode> {
  const issues: Issue<RecordIssueCode>[] = [];
  const bad = (code: RecordIssueCode, path: string, params?: Record<string, number>) =>
    issues.push(params ? { code, path, params } : { code, path });
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    bad('badShape', '');
    return { ok: false, error: 'invalid', issues };
  }
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o).sort())
    if (!(RECORD_KEYS as readonly string[]).includes(k)) bad('unknownKey', k.slice(0, 40));

  const name = (k: 'store' | 'product', max: number): string => {
    const v = o[k];
    if (typeof v !== 'string') {
      bad('badShape', k);
      return '';
    }
    if (!textOk(v, max)) bad('badName', k);
    return v.trim();
  };
  const store = name('store', STORE_NAME_MAX);
  const product = name('product', PRODUCT_BOUNDS.nameMax);

  const cents = o.cents;
  const centsOk =
    typeof cents === 'number' &&
    Number.isInteger(cents) &&
    cents >= PRICE_BOUNDS.priceCents.min &&
    cents <= PRICE_BOUNDS.priceCents.max;
  if (!centsOk) bad('badPrice', 'cents');

  const looseRaw = o.loose;
  if (looseRaw !== undefined && typeof looseRaw !== 'boolean') bad('badShape', 'loose');
  const loose = looseRaw === true;
  let pack: PackText | null = null;
  if (loose) {
    if (o.pack !== undefined) bad('badPack', 'pack');
  } else {
    pack = parsePackText(o.pack);
    if (pack === null) bad('badPack', 'pack');
  }

  const today = opts.today;
  let observedOn: IsoDate = today;
  if (o.on !== undefined) {
    const max = opts.origin === 'web' ? PRICE_BOUNDS.webMaxAgeDays : PRICE_BOUNDS.maxRecordAgeDays;
    if (!isIsoDate(o.on)) bad('badDate', 'on');
    else if (o.on > today) bad('futureDate', 'on');
    else if (daysBetween(o.on, today) > max) bad('tooOld', 'on', { max });
    else observedOn = o.on;
  }

  let promoUntil: IsoDate | null = null;
  let promoMinPacks: number | null = null;
  const hasUntil = o.promoUntil !== undefined;
  const hasMin = o.promoMinPacks !== undefined;
  if (hasUntil || hasMin) {
    const until = o.promoUntil;
    const untilOk =
      isIsoDate(until) &&
      until >= observedOn &&
      until <= addDays(observedOn, PRICE_BOUNDS.promoMaxDays);
    const { min, max } = PRICE_BOUNDS.promoMinPacks;
    const m = o.promoMinPacks;
    const minOk = !hasMin || (typeof m === 'number' && Number.isInteger(m) && m >= min && m <= max);
    if (!untilOk) bad('badPromo', 'promoUntil');
    if (!minOk) bad('badPromo', 'promoMinPacks');
    if (untilOk && minOk) {
      promoUntil = until;
      promoMinPacks = hasMin ? (m as number) : 1;
    }
  }

  if (o.confirm !== undefined && typeof o.confirm !== 'boolean') bad('badShape', 'confirm');

  if (issues.length > 0 || !centsOk) return { ok: false, error: 'invalid', issues };
  return {
    ok: true,
    value: {
      store,
      product,
      cents,
      pack,
      loose,
      observedOn,
      promoUntil,
      promoMinPacks,
      confirm: o.confirm === true,
    },
  };
}

// ---- digests ----------------------------------------------------------------------------------

/** Grows `n` while the rendered page fits the budget; one row always fits. */
function fit(total: number, page: (n: number) => string): string {
  let best = page(Math.min(1, total));
  for (let n = 2; n <= total; n++) {
    const next = page(n);
    if (utf8Bytes(next) > PRICES_BRIEF_BYTES) break;
    best = next;
  }
  return best;
}

const euros = (cents: number): number => Number((cents / 100).toFixed(2));

/** Euro range, rounded outward; `[x, x]` when it collapses to an approximation. */
function euroRange(low: number, high: number): [number, number] {
  const r = displayRange(low, high);
  return 'approx' in r ? [euros(r.approx), euros(r.approx)] : [euros(r.low), euros(r.high)];
}

export interface EstimateDigestInput {
  readonly week: IsoDate | null;
  /** Lines of the current list worth pricing. */
  readonly lines: number;
  readonly summary: BasketSummary;
  /** Store names by store id. */
  readonly names: ReadonlyMap<string, string>;
  /** Number of `stale` candidates. */
  readonly recheck: number;
}

/** The `estimate` brief, one JSON line, at most `PRICES_BRIEF_BYTES` with at least one store row. */
export function estimateDigest(input: EstimateDigestInput): string {
  if (input.week === null || input.lines === 0) return render({ v: 1, week: null, lines: 0 });
  const { summary } = input;
  const name = (id: string): string => input.names.get(id) ?? '';
  const v = summary.verdict;
  const head: Record<string, unknown> = {
    v: 1,
    week: input.week,
    lines: input.lines,
    verdict: v.kind,
  };
  if (v.kind === 'unknown') head.reason = v.reason;
  if (v.kind === 'cheapest') {
    head.best = name(v.storeId);
    head.saving = euroRange(Math.max(0, v.saving.low), Math.max(0, v.saving.high));
  }
  if (summary.split)
    head.split = {
      with: name(summary.split.secondary),
      items: summary.split.moved.length,
      saving: euroRange(
        Math.max(0, summary.split.saving.low),
        Math.max(0, summary.split.saving.high),
      ),
    };
  const rows = summary.stores.map((s) => {
    const [lo, hi] = s.eligible ? euroRange(s.low, s.high) : [null, null];
    return [name(s.id), lo, hi, s.priced, s.missing, s.confidence];
  });
  return fit(rows.length, (n) => {
    const more = rows.length - n;
    return render({
      ...head,
      stores: rows.slice(0, n),
      ...(more > 0 ? { more } : {}),
      recheck: input.recheck,
    });
  });
}

/** `{ error: "unknownStore", known }`: store names added while the page fits; one always shows. */
export function unknownStoreDigest(known: readonly string[]): string {
  const page = (n: number): string => {
    const more = known.length - n;
    return render({
      error: 'unknownStore',
      known: known.slice(0, n),
      ...(more > 0 ? { more } : {}),
    });
  };
  return fit(known.length, page);
}

export type StaleEmptyWhy = 'emptyList' | 'noStores' | 'allFresh';

/** Why `stale` has nothing to show. */
export function staleEmptyWhy(lines: number, stores: number): StaleEmptyWhy {
  return lines === 0 ? 'emptyList' : stores === 0 ? 'noStores' : 'allFresh';
}

export interface StaleDigestInput {
  readonly asOf: IsoDate;
  /** Candidates in `recheckCandidates` order. */
  readonly candidates: readonly RecheckCandidate[];
  /** The 041 product name of an item key. */
  readonly productName: (key: ItemKey) => string;
  readonly empty: StaleEmptyWhy;
}

/** The `stale` brief: at most `STALE_LIMIT` items within the byte budget; `more` counts the rest. */
export function staleDigest(input: StaleDigestInput): string {
  const all = input.candidates;
  if (all.length === 0) return render({ v: 1, asOf: input.asOf, items: [], why: input.empty });
  const rows = all
    .slice(0, STALE_LIMIT)
    .map((c) => [
      c.storeName,
      input.productName(c.key),
      c.pack ? packText(c.pack) : null,
      c.last ? c.last.cents : null,
      c.last ? c.last.on : null,
      c.kind,
    ]);
  return fit(rows.length, (n) => {
    const more = all.length - n;
    return render({
      v: 1,
      asOf: input.asOf,
      items: rows.slice(0, n),
      ...(more > 0 ? { more } : {}),
    });
  });
}

export interface RecordFailure {
  /** Index of the price in the call. */
  readonly i: number;
  readonly code: string;
  /** Small, numeric or short-name details; `suggest` (names) is trimmed to fit. */
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface RecordDigestInput {
  readonly saved: number;
  readonly dup: number;
  readonly failed: readonly RecordFailure[];
  /** Live store names, once, when a store was unknown. */
  readonly stores?: readonly string[];
  readonly withShape?: boolean;
}

/**
 * The `record` response. Failures are added in order while the response without `shape` stays within the
 * budget (the shape is appended afterwards, once); suggestions inside an entry shrink first; `more` counts what was left out.
 */
export function recordDigest(input: RecordDigestInput): string {
  const body = (
    failed: readonly unknown[],
    more: number,
    stores?: readonly string[],
    shape = false,
  ): string =>
    render({
      v: 1,
      saved: input.saved,
      dup: input.dup,
      failed,
      ...(more > 0 ? { more } : {}),
      ...(stores && stores.length > 0 ? { stores } : {}),
      ...(shape ? { shape: PRICE_RECORD_SHAPE } : {}),
    });
  const entry = (f: RecordFailure, keepSuggest: number): unknown[] => {
    if (!f.detail) return [f.i, f.code];
    const d: Record<string, unknown> = { ...f.detail };
    if (Array.isArray(d.suggest)) {
      if (keepSuggest <= 0) delete d.suggest;
      else d.suggest = d.suggest.slice(0, keepSuggest);
    }
    return [f.i, f.code, d];
  };
  const withShape = input.withShape === true;
  const total = input.failed.length;
  const shown: unknown[] = [];
  for (const [idx, f] of input.failed.entries()) {
    const maxSuggest = Array.isArray(f.detail?.suggest) ? f.detail.suggest.length : 0;
    let placed = false;
    for (let k = maxSuggest; k >= 0 && !placed; k--) {
      const e = entry(f, k);
      const bytes = utf8Bytes(body([...shown, e], total - idx - 1, undefined, false));
      if (bytes <= PRICES_BRIEF_BYTES) {
        shown.push(e);
        placed = true;
      } else if (idx === 0 && k === 0) {
        // One row is always shown; a bare entry is the smallest there is.
        shown.push([f.i, f.code]);
        placed = true;
      }
    }
    if (!placed) break;
  }
  const more = total - shown.length;
  let stores: string[] | undefined;
  if (input.stores && input.stores.length > 0) {
    let acc: string[] = [];
    for (const n of input.stores) {
      const next: string[] = [...acc, n];
      if (utf8Bytes(body(shown, more, next, false)) > PRICES_BRIEF_BYTES) break;
      acc = next;
    }
    stores = acc;
  }
  return body(shown, more, stores, withShape);
}
