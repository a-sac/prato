import { ptPT } from '../src/i18n/pt-PT.ts';
import type { Page } from '@playwright/test';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Compras → Itens recorrentes (spec 041e). Household-shared and idempotent: the journey starts and
// ends with "Leite meio-gordo" not repeating. Runs on `mobile-360` only (two browser contexts).
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const r = ptPT.screens.shopping.recurring;
const LEITE = 'Leite meio-gordo';

async function stopIfRepeating(page: Page, name = LEITE) {
  const row = page.getByRole('group', { name, exact: true });
  if (await row.isVisible()) {
    await row.getByRole('button', { name: new RegExp(r.stop) }).click();
    await expect(page.getByRole('button', { name: r.undo })).toBeVisible();
  }
}

test.describe('Itens recorrentes', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A adds weekly and sets every 2 weeks; B sees it, stops and undoes', async ({ browser }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras');
      await a.getByRole('link', { name: r.link }).click();
      await expect(a).toHaveURL(/\/compras\/recorrentes$/);
      await expect(a.locator('h1')).toHaveText(r.title);
      await expect(a.getByRole('combobox', { name: r.add })).toBeVisible();
      await stopIfRepeating(a);

      const field = a.getByRole('combobox', { name: r.add });
      await field.fill('Leite meio');
      // By keyboard: other specs leave "Compras habituais" chips that make the page scroll, and a
      // pointer click scrolls the option into view, which closes React Aria's popover.
      const option = a.getByRole('option', { name: new RegExp(LEITE) });
      await expect(option).toBeVisible();
      await expect(async () => {
        await a.keyboard.press('ArrowDown');
        await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
      }).toPass({ timeout: 5000 });
      await a.keyboard.press('Enter');
      const row = a.getByRole('group', { name: LEITE });
      await expect(row).toBeVisible();
      const saved = a.waitForResponse(
        (res) =>
          res.url().includes('/api/products/') && res.request().method() === 'PATCH' && res.ok(),
      );
      await row.getByRole('combobox', { name: r.frequency }).selectOption({ label: r.every2 });
      await saved;
      await expect(row.getByText(/^Próxima vez: semana de /)).toBeVisible();
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });

      const b = await ctxB.newPage();
      await b.goto('/compras/recorrentes');
      const bRow = b.getByRole('group', { name: LEITE });
      await expect(bRow.getByRole('combobox', { name: r.frequency })).toHaveValue('2');
      await bRow.getByRole('button', { name: new RegExp(r.stop) }).click();
      const undo = b.getByRole('button', { name: r.undo });
      await expect(undo).toBeFocused();
      await undo.click();
      await expect(b.getByRole('group', { name: LEITE })).toBeVisible();
      await stopIfRepeating(b);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('A adds a custom product by keyboard, B sees it, A stops it by keyboard', async ({
    browser,
  }, testInfo) => {
    // Every project and retry shares the server's in-memory DB: a fixed name would already be a
    // known product after the first run, so there would be no "Adicionar «…»" option to pick.
    const run = `${String(testInfo.repeatEachIndex)} ${String(testInfo.retry)}`;
    const CUSTOM = `Zzteste recorrente ${testInfo.project.name.replaceAll('-', ' ')} ${run}`;
    const aisles = Object.values(ptPT.screens.shopping.aisles).join('|');
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras/recorrentes');
      await expect(a.locator('h1')).toHaveText(r.title);
      const field = a.getByRole('combobox', { name: r.add });
      await expect(field).toBeVisible();
      await stopIfRepeating(a, CUSTOM);

      await field.focus();
      await a.keyboard.type(CUSTOM);
      const option = a.getByRole('option', {
        name: new RegExp(`Adicionar «${CUSTOM}»`),
      });
      await expect(option).toBeVisible();
      const created = a.waitForResponse(
        (res) =>
          res.url().includes('/api/products') && res.request().method() === 'POST' && res.ok(),
      );
      // Similar products from earlier runs may be suggested first: move down to the new one.
      await expect(async () => {
        await a.keyboard.press('ArrowDown');
        await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
      }).toPass({ timeout: 5000 });
      await a.keyboard.press('Enter');
      await created;
      const row = a.getByRole('group', { name: CUSTOM, exact: true });
      await expect(row).toBeVisible();
      await expect(row.getByText(new RegExp(`^(${aisles})$`))).toBeVisible();
      await expectNoAxeViolations(a);

      const b = await ctxB.newPage();
      await b.goto('/compras/recorrentes');
      await expect(b.getByRole('group', { name: CUSTOM, exact: true })).toBeVisible();
      await expect(b.getByRole('group', { name: LEITE })).toHaveCount(0);

      const stop = row.getByRole('button', { name: new RegExp(r.stop) });
      await stop.focus();
      await a.keyboard.press('Enter');
      await expect(a.getByRole('button', { name: r.undo })).toBeFocused();
      await expect(a.getByRole('group', { name: CUSTOM, exact: true })).toHaveCount(0);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
