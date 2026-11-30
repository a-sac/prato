/**
 * Free-text names shown to the other household member (and, from 013, to their Claude) must not
 * carry control characters (NUL makes Postgres fail, newlines carry instruction-shaped text) or
 * bidi controls (they spoof how a name renders). Line/paragraph separators count as newlines.
 */
const UNSAFE_NAME_CHARS = /[\p{Cc}\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

export function hasUnsafeNameChars(s: string): boolean {
  return UNSAFE_NAME_CHARS.test(s);
}
