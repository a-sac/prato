import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Compras "Sugestão da época" card (spec 047b) against the real /api/shopping, at 360 px with two
// household members. The pick depends on the server's week, which e2e cannot move: every month of
// the committed calendar has candidates, so the test reads the product name from the card.
// Synthetic data only.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const s = ptPT.screens.shopping.seasonal;
const ADD_NAME = /^Adicionar à lista: (.+)$/;

test.describe('Compras seasonal card', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A adds by keyboard, B sees the item; axe in light and dark; no overflow', async ({
    browser,
  }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras');
      await expect(a.locator('h1')).toHaveText(ptPT.nav.shopping);
      const card = a.getByRole('region', { name: s.title });
      await expect(card).toBeVisible();
      await expect(card.getByText(s.why)).toBeVisible();

      expect(
        await a.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        ),
      ).toBe(false);
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });

      const add = card.getByRole('button', { name: ADD_NAME });
      const name = ADD_NAME.exec((await add.getAttribute('aria-label')) ?? '')?.[1] ?? '';
      expect(name).not.toBe('');
      // Keyboard order: Adicionar, then Agora não.
      await add.focus();
      await a.keyboard.press('Tab');
      await expect(card.getByRole('button', { name: s.dismiss })).toBeFocused();
      await add.focus();
      await a.keyboard.press('Enter');

      await expect(a.getByRole('checkbox', { name: new RegExp(name) })).toBeVisible();
      await expect(a.getByText(`Na lista: ${name}.`)).toBeVisible();
      await expect(a.locator('h2:focus')).toHaveCount(1);

      const b = await ctxB.newPage();
      await b.goto('/compras');
      await expect(b.getByRole('checkbox', { name: new RegExp(name) })).toBeVisible({
        timeout: 10_000,
      });
      // The key is on the list now, so B is never offered the same product again.
      await expect(
        b.getByRole('button', { name: ADD_NAME.source.replace('(.+)', name) }),
      ).toHaveCount(0);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('A dismisses next week on this device; B on another device still sees it', async ({
    browser,
  }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras');
      await a.getByRole('button', { name: ptPT.screens.week.nextWeek }).click();
      const cardA = a.getByRole('region', { name: s.title });
      await expect(cardA).toBeVisible();
      await cardA.getByRole('button', { name: s.dismiss }).click();
      await expect(cardA).toHaveCount(0);
      await expect(a.getByText(s.dismissed)).toBeVisible();

      await a.reload();
      await a.getByRole('button', { name: ptPT.screens.week.nextWeek }).click();
      await expect(a.getByRole('combobox', { name: ptPT.screens.shopping.addLabel })).toBeVisible();
      // The card needs the lazy index: give it time to show if it were going to.
      await a.waitForTimeout(1500);
      await expect(a.getByRole('region', { name: s.title })).toHaveCount(0);

      const b = await ctxB.newPage();
      await b.goto('/compras');
      await b.getByRole('button', { name: ptPT.screens.week.nextWeek }).click();
      await expect(b.getByRole('region', { name: s.title })).toBeVisible();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
