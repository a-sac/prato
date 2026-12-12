import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EQUIPMENT } from '../src/context/types';
import type { CatalogEntry } from '../src/foods/types';
import { normaliseName } from '../src/foods/normalise';
import { recipeContains, recipeFoods } from '../src/recipes/allergens';
import { bankMix, validateBank, type BankEntry } from '../src/recipes/bank';
import { RECIPE_TAGS } from '../src/recipes/types';

const root = new URL('../../../', import.meta.url);
const read = (p: string): unknown => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const catalog = read('content/foods/catalog.json') as CatalogEntry[];
const map = read('content/foods/allergens.json') as Record<string, never[]>;
const foods = recipeFoods(catalog, map);

const FILES = ['a', 'b', 'c'].filter((f) =>
  existsSync(new URL(`content/recipes/bank-${f}.json`, root)),
);
const banks = FILES.map((f) => ({
  f,
  entries: read(`content/recipes/bank-${f}.json`) as BankEntry[],
}));
const inOrder = (list: readonly string[], vocab: readonly string[]): boolean =>
  list.every((x, i) => i === 0 || vocab.indexOf(list[i - 1] ?? '') < vocab.indexOf(x));

describe('content/recipes', () => {
  it('has at least batch A', () => {
    expect(FILES).toContain('a');
  });

  for (const { f, entries } of banks) {
    describe(`bank-${f}.json`, () => {
      it('passes validateBank with no errors', () => {
        expect(validateBank(entries, foods)).toEqual({ ok: true, errors: [] });
      });
      it('is sorted by id with i1…iN keys, vocabulary order and metric units', () => {
        const ids = entries.map((e) => e.id);
        expect(ids).toEqual([...ids].sort());
        for (const { id, content: c } of entries) {
          expect(
            c.ingredients.map((i) => i.key),
            id,
          ).toEqual(c.ingredients.map((_, i) => `i${String(i + 1)}`));
          expect(inOrder(c.equipment, EQUIPMENT), id).toBe(true);
          expect(inOrder(c.tags, RECIPE_TAGS), id).toBe(true);
          for (const i of c.ingredients)
            if (i.unit === 'unit') expect(i.gramsEach, `${id} ${i.key}`).toBeDefined();
        }
      });
      it('uses the agreed servings', () => {
        for (const { id, content: c } of entries) {
          const light = c.meals.length === 0;
          if (c.tags.includes('soup')) expect(c.servings, id).toBe(6);
          else if (light) expect(c.servings, id).toBeLessThanOrEqual(2);
          else expect(c.servings, id).toBe(4);
        }
      });
      it('keeps the robot variant off grilled and fried dishes', () => {
        for (const { id, content: c } of entries)
          if (c.bimby) expect(c.tags, id).not.toEqual(expect.arrayContaining(['grilled']));
        for (const { id, content: c } of entries)
          if (c.bimby) expect(c.tags.includes('fried'), id).toBe(false);
      });
      it('has defined allergens for every entry (never fail-closed)', () => {
        for (const { id, content: c } of entries)
          expect(recipeContains(c, foods), id).not.toBeUndefined();
      });
      it('keeps robot steps generic with units and no bare speed numbers', () => {
        for (const { id, content: c } of entries) {
          if (!c.bimby) continue;
          for (const step of c.bimby.steps) {
            if (/\d/.test(step)) expect(step, id).toMatch(/°C|velocidade|\bmin(utos?)?\b|\bs\b/);
            expect(step, id).not.toMatch(/vel\.?\s*\d|velocidade\s*\d/i);
          }
          const text = c.bimby.steps.join(' ');
          expect(text, id).toMatch(/\bcopo\b|cesto de vapor/);
          if (text.includes('dourad')) expect(text, id).toMatch(/copo/);
        }
      });
      it('has robot variants on at least 34 % of entries (headroom over 30 %)', () => {
        expect(bankMix(entries).robot / entries.length).toBeGreaterThanOrEqual(0.34);
      });
      it('meets the mix rules (AC8)', () => {
        const m = bankMix(entries);
        expect(m.total).toBeGreaterThanOrEqual(45);
        expect(m.total).toBeLessThanOrEqual(55);
        expect(m.main / m.total).toBeGreaterThanOrEqual(0.7);
        expect(m.breakfast).toBeGreaterThanOrEqual(5);
        expect(m.snack).toBeGreaterThanOrEqual(3);
        expect(m.soup).toBeGreaterThanOrEqual(5);
        expect(m.fishSeafood / m.main).toBeGreaterThanOrEqual(0.25);
        expect(m.lightProtein / m.main).toBeGreaterThanOrEqual(0.2);
        expect(m.redMeat / m.main).toBeLessThanOrEqual(0.12);
        expect(m.packable / m.main).toBeGreaterThanOrEqual(0.4);
        expect(m.easy / m.total).toBeGreaterThanOrEqual(0.5);
        expect(m.quick / m.total).toBeGreaterThanOrEqual(0.3);
        expect(m.robot / m.total).toBeGreaterThanOrEqual(0.3);
      });
    });
  }

  it('has unique ids and names across files', () => {
    const all = banks.flatMap((b) => b.entries);
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
    expect(new Set(all.map((e) => normaliseName(e.content.name))).size).toBe(all.length);
  });

  it.runIf(FILES.length === 3)('whole bank has 140–160 entries', () => {
    const n = banks.reduce((s, b) => s + b.entries.length, 0);
    expect(n).toBeGreaterThanOrEqual(140);
    expect(n).toBeLessThanOrEqual(160);
  });
});
