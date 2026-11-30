import { describe, expect, it } from 'vitest';
import { hasUnsafeNameChars } from './text.ts';

describe('hasUnsafeNameChars', () => {
  it.each(['a\u0000b', 'a\nb', 'a\rb', 'a\tb', 'a\u0007b', 'a\u007Fb', 'a\u0085b', 'a\u2028b'])(
    'flags control character in %j',
    (s) => {
      expect(hasUnsafeNameChars(s)).toBe(true);
    },
  );

  it.each(['\u200E', '\u200F', '\u202A', '\u202E', '\u2066', '\u2069'])(
    'flags bidi control %j',
    (c) => {
      expect(hasUnsafeNameChars(`Casa${c}`)).toBe(true);
    },
  );

  it.each(['Casa', 'Casa da Avó', 'Família Silva-Santos', '🏠 Lar', 'بيت', 'a b'])(
    'accepts %j',
    (s) => {
      expect(hasUnsafeNameChars(s)).toBe(false);
    },
  );
});
