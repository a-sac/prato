import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Lojas → "Orçamento e loja principal" (spec 064d). Household-shared: B sees what A saved.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const s = ptPT.screens.shopping.stores;

test.describe('Orçamento e loja principal', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A sets a budget and a main store, B sees them, A removes the budget', async ({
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
      await expect(a.getByRole('heading', { name: STORE })).toBeVisible();

      await a.getByLabel(s.settings.budget, { exact: true }).fill('20');
      await a.getByRole('button', { name: s.settings.saveBudget }).click();
      await expect(a.getByText(s.settings.budgetSaved)).toBeVisible();
      await a.getByLabel(s.settings.mainStore, { exact: true }).selectOption({ label: STORE });
      await expect(a.getByText(s.settings.mainStoreSaved)).toBeVisible();

      await a.getByLabel(s.settings.budget, { exact: true }).fill('5');
      await a.getByRole('button', { name: s.settings.saveBudget }).click();
      await expect(a.getByText(s.settings.badBudget)).toBeVisible();
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });

      const b = await ctxB.newPage();
      await b.goto('/compras/lojas');
      await expect(b.getByLabel(s.settings.budget, { exact: true })).toHaveValue('20');
      await expect(b.getByLabel(s.settings.mainStore, { exact: true })).toContainText(STORE);

      await a.reload();
      await a.getByRole('button', { name: s.settings.removeBudget }).click();
      await expect(a.getByText(s.settings.budgetRemoved)).toBeVisible();
      await a
        .getByLabel(s.settings.mainStore, { exact: true })
        .selectOption({ label: s.settings.none });
      await expect(a.getByText(s.settings.mainStoreSaved)).toBeVisible();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
