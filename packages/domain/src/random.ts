declare const rngBrand: unique symbol;

/** Immutable PRNG state (uint32). */
export type RngState = number & { readonly [rngBrand]: true };

export function seedRng(seed: number): RngState {
  if (!Number.isFinite(seed)) {
    throw new RangeError('seed must be a finite number');
  }
  return (Math.trunc(seed) >>> 0) as RngState;
}

/** mulberry32. Returns a value in [0, 1) and the next state. */
export function nextFloat(s: RngState): readonly [value: number, next: RngState] {
  const next = ((s + 0x6d2b79f5) >>> 0) as RngState;
  let t: number = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}

/** FNV-1a over UTF-16 code units: a stable, pure 32-bit hash for seeds and tie-breaking. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}
