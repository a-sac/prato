/**
 * Plain text: control (Cc), format (Cf: bidi marks, zero-width incl. ZWJ, BOM, tags) and
 * line/paragraph separator (Zl, Zp) characters are rejected. They break digest lines or spoof text.
 * ZWJ emoji sequences are therefore rejected too (accepted trade-off).
 */
const UNSAFE_LABEL_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u{E0000}-\u{E007F}]/u;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * True when `s` is plain text and safe to persist as-is (also in `jsonb`). Without `lineBreaks` it is
 * also safe to show inline in a digest line. With `lineBreaks`, LF (`\n`) is also allowed, for
 * multi-line notes; CR never is (callers normalise CRLF first with `normaliseLineBreaks`). Such
 * text is NOT safe inline: render it through `toDigestLine` or as a separate quoted block. The only
 * implementation of this rule.
 */
export function isPlainText(s: string, opts?: { readonly lineBreaks?: boolean }): boolean {
  const body = opts?.lineBreaks ? s.replaceAll('\n', '') : s;
  return !UNSAFE_LABEL_RE.test(body) && !LONE_SURROGATE_RE.test(s);
}

/** CRLF to LF; nothing else changes. For the boundary, before validating multi-line notes. */
export function normaliseLineBreaks(s: string): string {
  return s.replaceAll('\r\n', '\n');
}

/**
 * One line for a digest or MCP brief: every line break (CRLF, CR, LF) becomes ` / `, so multi-line
 * notes cannot add lines that look like plan entries or instructions (safety 11). Nothing else
 * changes. Every renderer that inlines `notes` must use this (or render notes as a separate block).
 */
export function toDigestLine(s: string): string {
  return s.replace(/\r\n|[\r\n]/g, ' / ');
}
