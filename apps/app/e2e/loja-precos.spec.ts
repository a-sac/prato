import type { Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Compras → Lojas → store prices (spec 060e). Household-shared: the store name is unique per run.
// Runs on `mobile-360` only (two browser contexts).
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const s = ptPT.screens.shopping.stores;

// The plain field is swapped for the lazy combobox once the product index loads, so a single
// fill can land before the list can open: retype until the suggestion shows.
async function searchProduct(page: Page, name: string) {
  const option = page.getByRole('option', { name: new RegExp(name) }).first();
  await expect(async () => {
    const field = page.getByRole('combobox', { name: s.product });
    await field.focus();
    await field.fill('');
    await page.keyboard.type(name);
    await expect(option).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10000 });
  return option;
}

test.describe('Preços de uma loja', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A adds a price, B sees it, A confirms a x10 typo, and deletes it', async ({
    browser,
  }, testInfo) => {
    const STORE = `Loja Um ${testInfo.project.name.replaceAll('-', ' ')} ${String(testInfo.repeatEachIndex)} ${String(testInfo.retry)}`;
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras/lojas');
      await a.getByLabel(s.name).fill(STORE);
      await a.getByRole('button', { name: s.add }).click();
      const row = a.getByRole('listitem').filter({ hasText: STORE });
      await row.getByRole('link', { name: new RegExp(s.viewPrices) }).click();
      await expect(a.locator('h1')).toHaveText(s.pricesTitle.replace('{store}', STORE));

      const option = await searchProduct(a, 'Arroz cru');
      await expect(async () => {
        await a.keyboard.press('ArrowDown');
        await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
      }).toPass({ timeout: 5000 });
      await a.keyboard.press('Enter');
      await a.getByLabel(s.price).fill('1,89');
      await a.getByLabel(s.packSize.replace('({unit})', '(g)')).fill('1000');
      await a.getByRole('button', { name: s.savePrice }).click();
      await expect(a.getByText(s.saved)).toBeVisible();
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });

      const b = await ctxB.newPage();
      await b.goto('/compras/lojas');
      await b
        .getByRole('listitem')
        .filter({ hasText: STORE })
        .getByRole('link', { name: new RegExp(s.viewPrices) })
        .click();
      await expect(b.getByRole('heading', { name: 'Arroz cru' })).toBeVisible();

      // A x10 typo asks for confirmation first.
      const again = await searchProduct(a, 'Arroz cru');
      await expect(async () => {
        await a.keyboard.press('ArrowDown');
        await expect(again).toHaveAttribute('data-focused', 'true', { timeout: 200 });
      }).toPass({ timeout: 5000 });
      await a.keyboard.press('Enter');
      await a.getByLabel(s.price).fill('18,90');
      await a.getByLabel(s.packSize.replace('({unit})', '(g)')).fill('1000');
      await a.getByRole('button', { name: s.savePrice }).click();
      await expect(a.getByRole('button', { name: s.confirm })).toBeFocused();
      await a.keyboard.press('Enter');
      await expect(a.getByText(s.saved)).toBeVisible();

      await a
        .getByRole('button', { name: new RegExp(s.deletePrice) })
        .first()
        .click();
      await expect(a.getByRole('button', { name: new RegExp(s.undo) })).toBeFocused();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
