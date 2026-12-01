import { isPlainText } from '@prato/domain';

/**
 * Free-text names shown to the other household member (and, from 013, to their Claude) must be
 * single-line plain text: the shared domain rule rejects control, format (zero-width, bidi, tag
 * block), line/paragraph separator characters and lone surrogates. No line breaks are allowed.
 */
export function hasUnsafeNameChars(s: string): boolean {
  return !isPlainText(s);
}
