import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, type IsoDate } from '../dates';
import type { ListItem } from '../grocery/list';
import { utf8Bytes } from '../utf8';
import { PRICE_BOUNDS } from './bounds';
import {
  PRICE_RECORD_SHAPE,
  PRICES_BRIEF_BYTES,
  basketWeek,
  packText,
  parsePackText,
  parseRecordItem,
  recordDigest,
  unknownStoreDigest,
} from './mcp';

/** The response size without its `shape` hint, which the 610-byte bound does not count (AC9). */
const SHAPE_BYTES = utf8Bytes(`,"shape":${JSON.stringify(PRICE_RECORD_SHAPE)}`);
const withoutShape = (text: string): number =>
  utf8Bytes(text) - (text.includes('"shape"') ? SHAPE_BYTES : 0);

const RUN = { numRuns: 200, seed: 63_002 } as const;
const TODAY = '2026-06-17' as IsoDate; // a Wednesday
const MON = '2026-06-15';
const NEXT = '2026-06-22';
const NOW = Date.parse('2026-06-17T10:00:00Z');

const item = (id: string, start: IsoDate | null): ListItem => ({
  id,
  start,
  key: `name:${id}`,
  name: id,
  aisle: 'dryGoods',
  unit: 'g',
  qty: 100,
  packs: [],
  cooked: false,
  check: false,
  origins: ['meal'],
  uses: [],
  checked: false,
  checkedAt: NOW,
  atHome: false,
  atHomeAt: 0,
  removed: false,
  removedAt: 0,
});

describe('basketWeek', () => {
  it('prefers this week, then next week, else null', () => {
    expect(basketWeek([item('a', MON), item('b', NEXT)], TODAY)).toBe(MON);
    expect(basketWeek([item('b', NEXT)], TODAY)).toBe(NEXT);
    expect(basketWeek([], TODAY)).toBeNull();
    expect(basketWeek([{ ...item('a', MON), removed: true }, item('b', NEXT)], TODAY)).toBe(NEXT);
    expect(basketWeek([item('m', null)], TODAY)).toBe(MON);
  });
});

describe('pack text', () => {
  it('parses the documented forms', () => {
    expect(parsePackText('500 g')).toEqual({ unit: 'g', size: 500 });
    expect(parsePackText('1,5 l')).toEqual({ unit: 'ml', size: 1500 });
    expect(parsePackText('1.5 KG')).toEqual({ unit: 'g', size: 1500 });
    expect(parsePackText('33 cl')).toEqual({ unit: 'ml', size: 330 });
    expect(parsePackText('6 un')).toEqual({ unit: 'unit', size: 6 });
    for (const bad of [
      '',
      'kg',
      '1 lb',
      '0 g',
      '1,5 un',
      '1,2345 kg',
      '99999999 g',
      '500g!',
      5,
      null,
    ])
      expect(parsePackText(bad)).toBeNull();
  });
  it('round-trips through packText', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('g', 'ml', 'unit' as const),
        fc.integer({ min: 1, max: 25_000 }),
        (unit, size) => {
          const s = unit === 'unit' ? Math.min(size, 100) : size;
          const t = packText({ unit, size: s, loose: false });
          expect(parsePackText(t)).toEqual({ unit, size: s });
        },
      ),
      RUN,
    );
    expect(packText({ unit: 'g', size: 1000, loose: true })).toBe('kg');
    expect(packText({ unit: 'ml', size: 1000, loose: false })).toBe('1 l');
  });
});

describe('parseRecordItem', () => {
  const ok = { store: 'Alfa', product: 'Leite', cents: 89, pack: '1 l' };
  it('accepts the minimal item and defaults on to today', () => {
    const r = parseRecordItem(ok, { origin: 'web', today: TODAY });
    expect(r).toMatchObject({
      ok: true,
      value: { cents: 89, observedOn: TODAY, confirm: false, loose: false },
    });
  });
  it('flags unknown keys, bad packs and dates by path', () => {
    const codes = (x: unknown, origin: 'web' | 'user' = 'web') => {
      const r = parseRecordItem(x, { origin, today: TODAY });
      return r.ok ? [] : (r.issues ?? []).map((i) => `${i.code}:${i.path}`);
    };
    expect(codes({ ...ok, personId: 'x' })).toEqual(['unknownKey:personId']);
    expect(codes({ ...ok, pack: 'lots' })).toEqual(['badPack:pack']);
    expect(codes({ ...ok, pack: undefined })).toEqual(['badPack:pack']);
    expect(codes({ ...ok, loose: true })).toEqual(['badPack:pack']);
    expect(codes({ ...ok, cents: 0 })).toEqual(['badPrice:cents']);
    expect(codes({ ...ok, on: addDays(TODAY, -8) })).toEqual(['tooOld:on']);
    expect(codes({ ...ok, on: addDays(TODAY, -8) }, 'user')).toEqual([]);
    expect(codes({ ...ok, on: addDays(TODAY, -731) }, 'user')).toEqual(['tooOld:on']);
    expect(codes({ ...ok, on: addDays(TODAY, 1) })).toEqual(['futureDate:on']);
    expect(codes({ ...ok, promoMinPacks: 2 })).toEqual(['badPromo:promoUntil']);
    expect(codes('x')).toEqual(['badShape:']);
    const tooOld = parseRecordItem(
      { ...ok, on: addDays(TODAY, -8) },
      { origin: 'web', today: TODAY },
    );
    expect(!tooOld.ok && tooOld.issues?.[0]?.params).toEqual({ max: 7 });
  });
  it('accepts a loose item and a promo', () => {
    const r = parseRecordItem(
      {
        store: 'A',
        product: 'Maçã',
        cents: 199,
        loose: true,
        promoUntil: addDays(TODAY, 5),
        promoMinPacks: 2,
      },
      { origin: 'user', today: TODAY },
    );
    expect(r).toMatchObject({ ok: true, value: { loose: true, pack: null, promoMinPacks: 2 } });
  });
  it('is total and never yields out-of-bounds cents or an old web date', () => {
    fc.assert(
      fc.property(fc.anything(), fc.constantFrom('web', 'user' as const), (x, origin) => {
        const r = parseRecordItem(x, { origin, today: TODAY });
        if (r.ok) {
          expect(r.value.cents).toBeGreaterThanOrEqual(PRICE_BOUNDS.priceCents.min);
          expect(r.value.cents).toBeLessThanOrEqual(PRICE_BOUNDS.priceCents.max);
          if (origin === 'web') expect(r.value.observedOn >= addDays(TODAY, -7)).toBe(true);
          expect(r.value.observedOn <= TODAY).toBe(true);
        }
      }),
      RUN,
    );
    fc.assert(
      fc.property(
        fc.record(
          {
            store: fc.string({ maxLength: 50 }),
            product: fc.string({ maxLength: 70 }),
            cents: fc.oneof(fc.integer({ min: -5, max: 200_000 }), fc.double()),
            pack: fc.string({ maxLength: 12 }),
            on: fc.oneof(
              fc.string({ maxLength: 12 }),
              fc.integer({ min: -20, max: 3 }).map((n) => addDays(TODAY, n)),
            ),
            loose: fc.boolean(),
          },
          { requiredKeys: [] },
        ),
        (x) => {
          const r = parseRecordItem(x, { origin: 'web', today: TODAY });
          if (r.ok) expect(r.value.observedOn >= addDays(TODAY, -7)).toBe(true);
        },
      ),
      RUN,
    );
  });
  it('keeps the shape reference small', () => {
    expect(PRICE_RECORD_SHAPE.length).toBeLessThan(400);
  });
});

describe('recordDigest', () => {
  it('stays within the budget for any failures, counts the rest, and escapes tags', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            i: fc.integer({ min: 0, max: 19 }),
            code: fc.constantFrom('unknownProduct', 'unknownStore', 'priceJump', 'badPack'),
            detail: fc.option(
              fc.record({
                suggest: fc.array(
                  fc.string({ maxLength: 60 }).map((s) => `😀<${s}>`),
                  { maxLength: 3 },
                ),
              }),
              { nil: undefined },
            ),
          }),
          { maxLength: 20 },
        ),
        fc.array(fc.string({ maxLength: 40 }), { maxLength: 20 }),
        (failed, stores) => {
          const fs = failed.map((f) => ({
            i: f.i,
            code: f.code,
            ...(f.detail ? { detail: f.detail } : {}),
          }));
          const text = recordDigest({ saved: 3, dup: 1, failed: fs, stores, withShape: false });
          const j = JSON.parse(text) as { failed: unknown[]; more?: number; stores?: string[] };
          expect(j.failed.length + (j.more ?? 0)).toBe(failed.length);
          expect(withoutShape(text)).toBeLessThanOrEqual(610);
          expect(text).not.toMatch(/[<>]/);
        },
      ),
      RUN,
    );
  });
  it('keeps the bound with the shape and many failures', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            i: fc.integer({ min: 0, max: 19 }),
            code: fc.constantFrom('unknownProduct', 'unknownStore', 'priceJump'),
            detail: fc.record({
              suggest: fc.array(
                fc.string({ maxLength: 60 }).map((s) => `😀<${s}>`),
                { maxLength: 3 },
              ),
            }),
          }),
          { minLength: 1, maxLength: 20 },
        ),
        fc.array(fc.string({ maxLength: 40 }), { maxLength: 10 }),
        (failed, stores) => {
          const text = recordDigest({ saved: 1, dup: 0, failed, stores, withShape: true });
          const j = JSON.parse(text) as { failed: unknown[]; more?: number; shape: string };
          expect(j.shape).toBe(PRICE_RECORD_SHAPE);
          expect(j.failed.length + (j.more ?? 0)).toBe(failed.length);
          expect(withoutShape(text)).toBeLessThanOrEqual(PRICES_BRIEF_BYTES);
        },
      ),
      RUN,
    );
  });
  it('lists every failure of a mixed call when the shape is requested (AC9)', () => {
    const failed = Array.from({ length: 6 }, (_, i) => ({
      i,
      code: i === 0 ? 'badShape' : 'unknownProduct',
    }));
    const j = JSON.parse(recordDigest({ saved: 0, dup: 0, failed, withShape: true })) as {
      failed: unknown[];
      more?: number;
      shape: string;
    };
    expect(j.failed).toHaveLength(6);
    expect(j.more).toBeUndefined();
    expect(j.shape).toBe(PRICE_RECORD_SHAPE);
  });
  it('trims the suggestions of a lone failure made of the longest tag names', () => {
    const name = `a${'<'.repeat(59)}`;
    for (const withShape of [false, true]) {
      const text = recordDigest({
        saved: 0,
        dup: 0,
        failed: [{ i: 0, code: 'unknownProduct', detail: { suggest: [name, name, name] } }],
        stores: ['Alfa', 'Beta'],
        withShape,
      });
      expect(withoutShape(text)).toBeLessThanOrEqual(PRICES_BRIEF_BYTES);
      expect(text).not.toMatch(/[<>]/);
    }
    const emoji = '😀'.repeat(60);
    const text = recordDigest({
      saved: 0,
      dup: 0,
      failed: [{ i: 0, code: 'unknownStore', detail: { suggest: [emoji, emoji, emoji] } }],
    });
    expect(utf8Bytes(text)).toBeLessThanOrEqual(610);
  });
  it('adds the shape only on request', () => {
    expect(
      JSON.parse(
        recordDigest({ saved: 0, dup: 0, failed: [{ i: 0, code: 'badShape' }], withShape: true }),
      ),
    ).toMatchObject({
      shape: PRICE_RECORD_SHAPE,
    });
    expect(JSON.parse(recordDigest({ saved: 2, dup: 0, failed: [] }))).toEqual({
      v: 1,
      saved: 2,
      dup: 0,
      failed: [],
    });
  });
});

describe('unknownStoreDigest', () => {
  it('lists known names within the bound, one at least, and counts the rest', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 40 }), { minLength: 1, maxLength: 20 }),
        (known) => {
          const text = unknownStoreDigest(known);
          const j = JSON.parse(text) as { error: string; known: string[]; more?: number };
          expect(j.error).toBe('unknownStore');
          expect(j.known.length).toBeGreaterThanOrEqual(1);
          expect(j.known.length + (j.more ?? 0)).toBe(known.length);
          expect(text).not.toMatch(/[<>]/);
          if (j.known.length > 1) expect(utf8Bytes(text)).toBeLessThanOrEqual(610);
        },
      ),
      RUN,
    );
  });
});
