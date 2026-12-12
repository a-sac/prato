import { normaliseName } from '../foods/normalise';
import type { CatalogEntry, FoodIssue } from '../foods/types';
import { AISLES } from './aisles';
import { PRODUCT_BOUNDS } from './bounds';

export type ProductIssueCode =
  'badShape' | 'badName' | 'badAisle' | 'duplicateKey' | 'nameClash' | 'tooManyAliases';

const KEYS = ['name', 'aliases', 'aisle'];

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const validName = (s: unknown): s is string =>
  typeof s === 'string' &&
  s.length >= 1 &&
  s.length <= PRODUCT_BOUNDS.nameMax &&
  normaliseName(s) !== '';

/**
 * Total check of `content/products/reference.json`: a list of `{ name, aliases?, aisle }`.
 * Names and aliases must not collide with the food catalog or with another entry (ADR-090).
 */
export function validateProductContent(
  content: unknown,
  catalog: readonly Pick<CatalogEntry, 'name' | 'aliases'>[],
): { readonly ok: boolean; readonly errors: readonly FoodIssue<ProductIssueCode>[] } {
  const errors: FoodIssue<ProductIssueCode>[] = [];
  const add = (code: ProductIssueCode, path: string): void => {
    errors.push({ code, path });
  };
  if (!Array.isArray(content)) return { ok: false, errors: [{ code: 'badShape', path: '' }] };

  const food = new Set<string>();
  for (const c of catalog) {
    food.add(normaliseName(c.name));
    for (const a of c.aliases) food.add(normaliseName(a));
  }
  const owner = new Map<string, { i: number; name: boolean }>();

  content.forEach((e: unknown, i) => {
    const p = `[${String(i)}]`;
    if (!isObj(e)) {
      add('badShape', p);
      return;
    }
    for (const k of Object.keys(e)) if (!KEYS.includes(k)) add('badShape', `${p}.${k}`);
    if (!(AISLES as readonly unknown[]).includes(e.aisle)) add('badAisle', `${p}.aisle`);

    const texts: { text: string; path: string }[] = [];
    if (!validName(e.name)) add('badName', `${p}.name`);
    else texts.push({ text: e.name, path: `${p}.name` });

    if (e.aliases !== undefined) {
      if (!Array.isArray(e.aliases)) add('badShape', `${p}.aliases`);
      else {
        if (e.aliases.length > PRODUCT_BOUNDS.aliasesMax) add('tooManyAliases', `${p}.aliases`);
        e.aliases.forEach((a: unknown, j) => {
          const ap = `${p}.aliases[${String(j)}]`;
          if (!validName(a)) add('badName', ap);
          else texts.push({ text: a, path: ap });
        });
      }
    }

    for (const { text, path } of texts) {
      const n = normaliseName(text);
      const prev = owner.get(n);
      const isName = path === `${p}.name`;
      if (prev === undefined) owner.set(n, { i, name: isName });
      if (isName && prev?.name === true && prev.i !== i) add('duplicateKey', path);
      else if (food.has(n) || prev !== undefined) add('nameClash', path);
    }
  });
  return { ok: errors.length === 0, errors };
}
