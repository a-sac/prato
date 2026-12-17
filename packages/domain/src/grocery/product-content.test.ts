import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validateProductContent } from './product-content';

const catalog = [
  { name: 'Sal', aliases: ['sal fino'] },
  { name: 'Leite', aliases: [] },
];
const valid = (): Record<string, unknown>[] => [
  { name: 'Detergente', aliases: ['detergente da loiça'], aisle: 'household' },
  { name: 'Champô', aisle: 'personalCare' },
];
type Doc = Record<string, unknown>[];
const at = (d: Doc, i: number): Record<string, unknown> => d[i] ?? {};

const mutators: [string, string, string, (d: Doc) => unknown][] = [
  ['badShape', '[1].extra', 'extra key', (d) => (at(d, 1).extra = 1)],
  ['badShape', '[1]', 'not object', (d) => (d[1] = 3 as never)],
  ['badShape', '[0].aliases', 'aliases not array', (d) => (at(d, 0).aliases = 'x')],
  ['badName', '[1].name', 'empty', (d) => (at(d, 1).name = '')],
  ['badName', '[1].name', 'punctuation only', (d) => (at(d, 1).name = '!!!')],
  ['badName', '[1].name', 'long', (d) => (at(d, 1).name = 'a'.repeat(61))],
  ['badName', '[1].name', 'number', (d) => (at(d, 1).name = 5)],
  ['badName', '[0].aliases[0]', 'bad alias', (d) => (at(d, 0).aliases = [''])],
  ['badAisle', '[1].aisle', 'unknown', (d) => (at(d, 1).aisle = 'moon')],
  ['badAisle', '[1].aisle', 'missing', (d) => delete at(d, 1).aisle],
  ['duplicateKey', '[1].name', 'same name', (d) => (at(d, 1).name = 'DETERGENTE')],
  ['nameClash', '[1].name', 'food name', (d) => (at(d, 1).name = 'Sal')],
  ['nameClash', '[1].name', 'food alias', (d) => (at(d, 1).name = 'sal fino')],
  ['nameClash', '[1].aliases[0]', 'food', (d) => (at(d, 1).aliases = ['leite'])],
  [
    'nameClash',
    '[1].aliases[0]',
    'other alias',
    (d) => (at(d, 1).aliases = ['Detergente da loiça']),
  ],
  ['nameClash', '[1].name', 'other alias as name', (d) => (at(d, 1).name = 'detergente da loica')],
  ['nameClash', '[0].aliases[1]', 'own duplicate', (d) => (at(d, 0).aliases = ['a', 'A'])],
  [
    'tooManyAliases',
    '[0].aliases',
    'six',
    (d) => (at(d, 0).aliases = ['a', 'b', 'c', 'd', 'e', 'f']),
  ],
];

describe('validateProductContent (AC8)', () => {
  it('accepts a valid document', () => {
    expect(validateProductContent(valid(), catalog)).toEqual({ ok: true, errors: [] });
  });
  it.each(mutators)('%s at %s (%s)', (code, path, _n, mutate) => {
    const d = valid();
    mutate(d);
    expect(validateProductContent(d, catalog).errors).toEqual([{ code, path }]);
  });
  it('rejects non-arrays', () => {
    for (const v of [null, {}, 'x', 3]) {
      expect(validateProductContent(v, catalog).errors).toEqual([{ code: 'badShape', path: '' }]);
    }
  });
  it('never throws on arbitrary JSON', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        expect(typeof validateProductContent(v, catalog).ok).toBe('boolean');
      }),
      { numRuns: 200, seed: 41_002 },
    );
  });
});
