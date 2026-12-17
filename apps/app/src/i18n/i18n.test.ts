import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { interpolate, ptPT, t } from './index.ts';

function leaves(o: unknown): string[] {
  if (typeof o === 'string') return [o];
  return Object.values(o as Record<string, unknown>).flatMap(leaves);
}

describe('t()', () => {
  it('returns catalog text for keys without placeholders (idempotent)', () => {
    expect(t('app.name')).toBe(ptPT.app.name);
    expect(t('app.name')).toBe(t('app.name'));
  });

  it('every leaf is a non-empty trimmed string', () => {
    for (const s of leaves(ptPT)) {
      expect(s.length).toBeGreaterThan(0);
      expect(s).toBe(s.trim());
    }
  });

  it('replaces placeholders verbatim ', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.stringMatching(/^\w{1,8}$/), fc.oneof(fc.string(), fc.integer()), {
          minKeys: 1,
        }),
        (vars) => {
          const keys = Object.keys(vars);
          const template = keys.map((k) => `{${k}}`).join('|');
          const out = interpolate(template, vars);
          expect(out).toBe(keys.map((k) => String(vars[k])).join('|'));
        },
      ),
    );
  });

  it('pageTitle contains the page verbatim', () => {
    fc.assert(
      fc.property(fc.string(), (page) => {
        expect(t('shell.pageTitle', { page })).toContain(page);
      }),
    );
  });

  it('a missing var throws', () => {
    expect(() => interpolate('{x}', {})).toThrow();
  });

  it('unknown key is a type error', () => {
    // @ts-expect-error unknown keys must not type-check
    expect(() => t('nope.key')).toThrow();
  });
});

describe('recipeTags (026f AC4)', () => {
  it('pins the 18 pt-PT labels', () => {
    expect(ptPT.recipeTags).toEqual({
      packable: 'Dá para a marmita',
      freezes: 'Congela bem',
      batch: 'Dá para cozinhar em lote',
      breakfast: 'Pequeno-almoço',
      snack: 'Lanche',
      soup: 'Sopa',
      salad: 'Salada',
      pasta: 'Massa',
      rice: 'Arroz',
      'oven-baked': 'No forno',
      grilled: 'Grelhado',
      stewed: 'Estufado',
      fried: 'Frito',
      raw: 'Cru',
      vegetarian: 'Vegetariano',
      vegan: 'Vegan',
      spicy: 'Picante',
      dessert: 'Sobremesa',
    });
  });
});
