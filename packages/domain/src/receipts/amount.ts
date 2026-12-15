export interface ParsedAmount {
  /** Integer cents, or thousandths for `'milli'`. Negative for a minus sign. */
  readonly value: number;
  /** True when an OCR look-alike letter was read as a digit. */
  readonly repaired: boolean;
}

const OCR_DIGIT: Readonly<Record<string, string>> = {
  O: '0',
  o: '0',
  l: '1',
  I: '1',
  '|': '1',
  S: '5',
  B: '8',
};
const MINUS = '-\u2212\u2013';
const LEADING_MINUS = new RegExp(`^[${MINUS}]`);
const TRAILING_MINUS = new RegExp(`[${MINUS}]$`);
const MONEY = /^(\d{1,3}(?:[.\s\u00a0\u202f]\d{3})+|\d+)[.,](\d{2})$/;
const MILLI = /^(\d{1,6})(?:[.,](\d{1,3}))?$/;
const REPAIRABLE = /^[\dOolI|SB.,\s\u00a0\u202f]+$/;

/**
 * Reads a pt-PT money amount (`'cents'`, the default) or a quantity in kg (`'milli'`) from one token.
 * Anything that is not clearly an amount gives null.
 */
export function parseAmount(
  token: string,
  scale: 'cents' | 'milli' = 'cents',
): ParsedAmount | null {
  let t = token.trim();
  if (t.length === 0 || t.length > 24) return null;
  let neg = false;
  if (LEADING_MINUS.test(t)) {
    neg = true;
    t = t.slice(1);
  }
  const trailing = (): boolean => {
    if (!TRAILING_MINUS.test(t)) return true;
    if (neg) return false;
    neg = true;
    t = t.slice(0, -1);
    return true;
  };
  if (!trailing()) return null;
  t = t.replace(/\s?(?:€|EUR)$/i, '');
  if (!trailing()) return null;
  t = t.trim();
  if (t.length === 0 || !/\d/.test(t)) return null;
  let repaired = false;
  if (/[OolI|SB]/.test(t)) {
    if (!REPAIRABLE.test(t)) return null;
    // A lowercase `l` right after the decimals is a litre suffix (`1,5l`), not a misread digit.
    // `I` and `|` are not units, so `1,8|` still repairs to 1,81.
    if (/[.,]\d+l$/.test(t)) return null;
    t = t.replace(/[OolI|SB]/g, (c) => OCR_DIGIT[c] ?? c);
    repaired = true;
  }
  let value: number;
  if (scale === 'cents') {
    const m = MONEY.exec(t);
    if (!m) return null;
    const whole = (m[1] ?? '').replace(/[^\d]/g, '');
    if (whole.length > 9) return null;
    value = Number(whole) * 100 + Number(m[2]);
  } else {
    const m = MILLI.exec(t);
    if (!m) return null;
    value = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
  }
  return { value: neg && value !== 0 ? -value : value, repaired };
}

/** Joins `0,89 EUR`, `2,5 %` and `0,50 -` so that a whitespace split yields one token each. */
export function tokensOf(text: string): string[] {
  return text
    .replace(/(\S)\s+(€|EUR)(?=\s|$)/gi, '$1$2')
    .replace(/(\d)\s+%/g, '$1%')
    .replace(/(\d)\s+-(?=\s|$)/g, '$1-')
    .split(/\s+/)
    .filter((t) => t.length > 0);
}
