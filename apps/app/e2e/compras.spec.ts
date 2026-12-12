import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Compras (spec 042d) against the real /api/shopping: QuickAdd, check-off by keyboard, B seeing
// A's change within a poll, the week switch, axe at 360px in light and dark. "Fazer lista" needs
// the week flow of 042c and is not covered here. Synthetic data only.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const s = ptPT.screens.shopping;

test.describe('Compras', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A adds and ticks an item by keyboard, B sees it; week switch; axe', async ({
    browser,
  }, testInfo) => {
    // The server's in-memory DB is shared by every project and retry: a fresh name each time.
    const run = `${String(testInfo.repeatEachIndex)} ${String(testInfo.retry)}`;
    const NAME = `Zzteste compras ${testInfo.project.name.replaceAll('-', ' ')} ${run}`;
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras');
      await expect(a.locator('h1')).toHaveText(ptPT.nav.shopping);

      const field = a.getByRole('combobox', { name: s.addLabel });
      await expect(field).toBeVisible();
      await field.focus();
      await a.keyboard.type(NAME);
      const option = a.getByRole('option', { name: new RegExp(`Adicionar «${NAME}»`) });
      await expect(option).toBeVisible();
      await expect(async () => {
        await a.keyboard.press('ArrowDown');
        await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
      }).toPass({ timeout: 5000 });
      await a.keyboard.press('Enter');
      const boxA = a.getByRole('checkbox', { name: new RegExp(NAME) });
      await expect(boxA).toBeVisible();
      await expect(boxA).not.toBeChecked();

      const b = await ctxB.newPage();
      await b.goto('/compras');
      const boxB = b.getByRole('checkbox', { name: new RegExp(NAME) });
      await expect(boxB).toBeVisible({ timeout: 10_000 });

      await boxA.focus();
      await a.keyboard.press('Space');
      await expect(boxA).toBeChecked();
      await expect(boxB).toBeChecked({ timeout: 10_000 });

      const next = a.getByRole('button', { name: ptPT.screens.week.nextWeek });
      await next.click();
      await expect(next).toHaveAttribute('aria-pressed', 'true');
      await a.getByRole('button', { name: ptPT.screens.week.thisWeek }).click();
      await expect(a.getByRole('checkbox', { name: new RegExp(NAME) })).toBeVisible();

      const overflow = await a.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow).toBe(false);
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
