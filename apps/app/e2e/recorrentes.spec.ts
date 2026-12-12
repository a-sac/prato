import { ptPT } from '../src/i18n/pt-PT.ts';
import type { Page } from '@playwright/test';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Compras → Itens recorrentes (spec 041e). Household-shared and idempotent: the journey starts and
// ends with "Leite meio-gordo" not repeating. Runs on `mobile-360` only (two browser contexts).
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const r = ptPT.screens.shopping.recurring;
const LEITE = 'Leite meio-gordo';

async function stopIfRepeating(page: Page, name = LEITE) {
  const row = page.getByRole('group', { name });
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
      await a.getByRole('option', { name: new RegExp(LEITE) }).click();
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
  }) => {
    const CUSTOM = 'Zzteste recorrente quarenta';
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
      await a.keyboard.press('ArrowDown');
      await a.keyboard.press('Enter');
      await created;
      const row = a.getByRole('group', { name: CUSTOM });
      await expect(row).toBeVisible();
      await expect(row.getByText(new RegExp(`^(${aisles})$`))).toBeVisible();
      await expectNoAxeViolations(a);

      const b = await ctxB.newPage();
      await b.goto('/compras/recorrentes');
      await expect(b.getByRole('group', { name: CUSTOM })).toBeVisible();
      await expect(b.getByRole('group', { name: LEITE })).toHaveCount(0);

      const stop = row.getByRole('button', { name: new RegExp(r.stop) });
      await stop.focus();
      await a.keyboard.press('Enter');
      await expect(a.getByRole('button', { name: r.undo })).toBeFocused();
      await expect(a.getByRole('group', { name: CUSTOM })).toHaveCount(0);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
