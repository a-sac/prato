import type { Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { expect } from './fixtures.ts';

const s = ptPT.screens.shopping;

/** Fills a `{name}` template from the catalog. */
export const fmt = (tpl: string, vars: Record<string, string | number>): string =>
  tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));

/** Adds an item by keyboard through Compras' QuickAdd and waits for its row. */
export async function quickAdd(page: Page, name: string): Promise<void> {
  const field = page.getByRole('combobox', { name: s.addLabel });
  await field.focus();
  await page.keyboard.type(name);
  const option = page.getByRole('option', { name: new RegExp(`Adicionar «${name}»`) });
  await expect(option).toBeVisible();
  await expect(async () => {
    await page.keyboard.press('ArrowDown');
    await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
  }).toPass({ timeout: 5000 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('checkbox', { name: new RegExp(name) })).toBeVisible();
}
