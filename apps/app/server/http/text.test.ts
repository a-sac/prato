import fc from 'fast-check';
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

  it.each([
    '\u{E0041}',
    '\u{E0000}',
    '\u{E007F}',
    '\u200B',
    '\u200C',
    '\u200D',
    '\u2060',
    '\uFEFF',
    '\u061C',
    '\uD800',
  ])('flags invisible character %j', (c) => {
    expect(hasUnsafeNameChars(`Casa${c}`)).toBe(true);
  });

  it('flags any string containing an invisible or control character', () => {
    const bad = fc.constantFrom(
      '\u200B',
      '\u200D',
      '\u2060',
      '\uFEFF',
      '\u061C',
      '\u202E',
      '\u{E0020}',
      '\u{E007F}',
      '\n',
      '\u0000',
    );
    fc.assert(
      fc.property(fc.string(), bad, fc.string(), (a, c, b) => {
        expect(hasUnsafeNameChars(`${a}${c}${b}`)).toBe(true);
      }),
    );
  });

  it.each(['José Ângela', 'João Conceição', 'Vovó Zé', 'Ação Órfã'])('accepts %j', (s) => {
    expect(hasUnsafeNameChars(s)).toBe(false);
  });

  it.each(['Casa', 'Casa da Avó', 'Família Silva-Santos', '🏠 Lar', 'بيت', 'a b'])(
    'accepts %j',
    (s) => {
      expect(hasUnsafeNameChars(s)).toBe(false);
    },
  );
});
