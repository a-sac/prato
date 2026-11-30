import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { unsafeCodePointArb } from '../test/arbitraries/plan-rules';
import { isPlainText, normaliseLineBreaks } from './text';

describe('isPlainText', () => {
  it('accepts accents, ordinals, fractions, NBSP and a single emoji', () => {
    for (const s of ['', 'ação', 'Pão de centeio', '½ chávena', '1.ª colher', 'n.º 2', 'a b', '🍽️'])
      expect(isPlainText(s)).toBe(true);
  });

  it('rejects controls, format characters, separators, tags and lone surrogates', () => {
    for (const s of [
      '\0',
      'a\tb',
      'a\nb',
      'a\rb',
      'so­ft',
      'a​b',
      '‮abc',
      '﻿',
      'a ',
      '\u{E0041}',
      '\uD800',
      'x\uDC00',
      '👨‍👩',
    ])
      expect(isPlainText(s)).toBe(false);
  });

  it('with lineBreaks, accepts LF only; CR, CRLF and other separators stay rejected', () => {
    expect(isPlainText('a\nb\n', { lineBreaks: true })).toBe(true);
    for (const s of ['a\r\nb', 'a\rb', 'a\tb', 'a b', 'a­b'])
      expect(isPlainText(s, { lineBreaks: true })).toBe(false);
    // removing LF must not pair a split surrogate
    expect(isPlainText('\uD83C\n\uDF7D', { lineBreaks: true })).toBe(false);
  });

  it('rejects any unsafe code point anywhere in a string', () => {
    fc.assert(
      fc.property(unsafeCodePointArb, fc.nat(6), (u, i) => {
        const base = 'Texto§';
        const s = `${base.slice(0, i)}${u}${base.slice(i)}`;
        expect(isPlainText(s)).toBe(false);
        if (u !== '\n') expect(isPlainText(s, { lineBreaks: true })).toBe(false);
      }),
      { numRuns: 300, seed: 2021 },
    );
  });
});

describe('normaliseLineBreaks', () => {
  it('turns CRLF into LF and leaves everything else as is', () => {
    expect(normaliseLineBreaks('a\r\nb\r\n')).toBe('a\nb\n');
    expect(normaliseLineBreaks('a\rb\n')).toBe('a\rb\n');
    expect(isPlainText(normaliseLineBreaks('linha 1\r\nlinha 2'), { lineBreaks: true })).toBe(true);
  });
});
