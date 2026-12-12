/** `nova` appends (`null`); a whole number inside the list edits that item; anything else is gone. */
export function resolveIndex(param: string, length: number): number | null | 'gone' {
  if (param === 'nova') return null;
  if (!/^\d{1,3}$/.test(param)) return 'gone';
  const n = Number(param);
  return n < length ? n : 'gone';
}
