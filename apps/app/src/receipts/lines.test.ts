import { describe, expect, it } from 'vitest';
import { ocrLinesOf, textItemsOf } from './lines.ts';

describe('textItemsOf', () => {
  it('flips y, falls back to the transform height and skips marked content', () => {
    const items = textItemsOf([
      { str: 'A', height: 0, transform: [1, 0, 0, -9, 5, 20] },
      { type: 'beginMarkedContent' },
    ]);
    expect(items).toEqual([{ str: 'A', x: 5, y: -20, h: 9 }]);
  });
});

describe('ocrLinesOf', () => {
  it('collapses whitespace, drops empty lines and rounds the confidence', () => {
    const lines = ocrLinesOf({
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                { text: '  A   B \n', confidence: 80.6 },
                { text: '   ', confidence: 99 },
              ],
            },
          ],
        },
      ],
    });
    expect(lines).toEqual([{ text: 'A B', conf: 81 }]);
  });
});
