/** UTF-8 length of one code point (the domain has no TextEncoder type). */
export function utf8CodePointBytes(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

/** UTF-8 length of a JS string (lone surrogates count 3, as `JSON.stringify` escapes them to 6). */
export function utf8Bytes(s: string): number {
  let n = 0;
  for (const ch of s) n += utf8CodePointBytes(ch);
  return n;
}
