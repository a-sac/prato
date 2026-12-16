import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  recipeContains,
  recipeFoods,
  servingSummary,
  validateBank,
  type BankEntry,
  type CatalogEntry,
  type RecipeFoods,
} from '@prato/domain';

const USAGE = 'usage: pnpm --filter @prato/app bank:summary <content/recipes/bank-x.json>';
const g = (n: number): string => String(Math.round(n));

/** A Markdown table with one row per entry, for the batch PR body (review aid, not a gate). */
export function renderSummary(entries: readonly BankEntry[], foods: RecipeFoods): string[] {
  const rows = entries.map(({ id, content: c }) => {
    const s = servingSummary(c, foods);
    const cats = Object.entries(s.gramsByCategory)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${k} ${g(v)}`)
      .join(', ');
    const unlinked = c.ingredients.filter((i) => i.foodId === undefined).map((i) => i.name);
    return [
      id,
      c.name,
      c.meals.length > 0
        ? c.meals.join('+')
        : c.tags.filter((t) => t === 'breakfast' || t === 'snack').join('+'),
      c.protein,
      String(c.totalMinutes),
      c.effort,
      c.bimby === undefined ? '' : 'sim',
      unlinked.length === 0 ? '' : unlinked.join('; '),
      (recipeContains(c, foods) ?? ['?']).join(', '),
      cats,
    ];
  });
  const head = [
    'id',
    'name',
    'meals',
    'protein',
    'min',
    'effort',
    'robot',
    'unlinked',
    'allergens',
    'g/serving',
  ];
  const esc = (s: string): string => s.replaceAll('|', '/');
  return [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ];
}

export function main(args: readonly string[], root: string, out: (line: string) => void): number {
  const file = args[0];
  if (file === undefined || args.length !== 1) {
    out(USAGE);
    return 2;
  }
  const read = (p: string): unknown => JSON.parse(readFileSync(resolve(root, p), 'utf8'));
  const foods = recipeFoods(
    read('content/foods/catalog.json') as CatalogEntry[],
    read('content/foods/allergens.json') as Record<string, never[]>,
  );
  const entries = JSON.parse(readFileSync(resolve(root, file), 'utf8')) as BankEntry[];
  const v = validateBank(entries, foods);
  for (const l of renderSummary(entries, foods)) out(l);
  out('');
  out(
    v.ok
      ? `${String(entries.length)} entries, validator ok`
      : `validator: ${String(v.errors.length)} issues`,
  );
  for (const e of v.errors) out(`- ${e.code} ${e.path}`);
  return v.ok ? 0 : 1;
}
