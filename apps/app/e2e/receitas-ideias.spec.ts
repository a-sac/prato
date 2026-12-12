import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Ideias de receitas (spec 027c): browse the bank, filter, open, add to the household, see it as
// added, and the partner (same household) sees the copy. Bank content is the committed reference
// recipes; nothing personal.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const b = ptPT.screens.recipes.bank;
const BANK_ID = 'skyr-com-manga-e-amendoas';
const BANK_NAME = 'Skyr com manga e amêndoas';

test.describe('recipe bank', () => {
  test('browse, filter, add, see it added; partner sees the copy; offline add disabled; axe', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const ctx = async (state: string) =>
      browser.newContext({
        storageState: state,
        ...(baseURL ? { baseURL } : {}),
        ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        viewport: { width: 360, height: 640 },
      });
    const a = await ctx(STATE.a);
    const partner = await ctx(STATE.b);
    const headers = { origin: baseURL ?? '' };
    try {
      // Start clean so the journey can run again: archive an earlier copy of this entry.
      const before = (await (await a.request.get('/api/recipe-bank')).json()) as {
        items: { id: string; addedId: string | null }[];
      };
      const old = before.items.find((i) => i.id === BANK_ID)?.addedId;
      if (old)
        expect((await a.request.delete(`/api/recipes/${old}`, { headers })).status()).toBe(204);

      const pa = await a.newPage();
      await pa.goto('/receitas');
      await pa.getByRole('link', { name: ptPT.screens.recipes.bank.link }).click();
      await expect(pa).toHaveURL(/\/receitas\/ideias$/);
      await expect(pa.locator('h1')).toHaveText(b.title);
      await expect(pa.getByRole('status').filter({ hasText: /ideias$/ })).toBeVisible();
      await expectNoAxeViolations(pa);
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );

      // Filter: Pequeno-almoço
      const group = pa.getByRole('group', { name: b.mealLegend });
      await group.getByRole('radio', { name: b.meal.breakfast }).check();
      const list = pa.getByRole('list', { name: b.listLabel });
      await expect(list.getByRole('link', { name: new RegExp(BANK_NAME) })).toBeVisible();
      await expectNoAxeViolations(pa);

      // Open and add
      await list.getByRole('link', { name: new RegExp(BANK_NAME) }).click();
      await expect(pa.locator('h1')).toHaveText(BANK_NAME);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });

      // Offline: the add button is disabled and hinted
      const add = pa.getByRole('button', { name: b.add });
      await a.setOffline(true);
      await expect(add).toHaveAttribute('aria-disabled', 'true');
      await a.setOffline(false);
      await expect(add).not.toHaveAttribute('aria-disabled', 'true');

      await add.click();
      await expect(pa).toHaveURL(/\/receitas\/(?!ideias)[^/]+$/);
      await expect(pa.locator('h1')).toHaveText(BANK_NAME);
      await expect(pa.getByRole('status').filter({ hasText: b.added })).toBeVisible();

      // Back in the ideas: shown as already added, with a link to the copy
      await pa.goto(`/receitas/ideias/${BANK_ID}`);
      await expect(pa.getByText(b.inHouse).first()).toBeVisible();
      await expect(pa.getByRole('link', { name: b.viewRecipe })).toBeVisible();
      await expect(pa.getByRole('button', { name: b.add })).toHaveCount(0);

      // Partner, same household
      const pp = await partner.newPage();
      await pp.goto('/receitas');
      await expect(
        pp
          .getByRole('list', { name: ptPT.screens.recipes.listLabel })
          .getByRole('link', { name: new RegExp(BANK_NAME) }),
      ).toBeVisible();
    } finally {
      await a.close();
      await partner.close();
    }
  });
});

test('Ideias: keyboard order follows the visual order', async ({
  browser,
  baseURL,
  extraHTTPHeaders,
}, info) => {
  test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
  const c = await browser.newContext({
    storageState: STATE.a,
    ...(baseURL ? { baseURL } : {}),
    ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
    viewport: { width: 360, height: 640 },
  });
  try {
    const p = await c.newPage();
    await p.goto('/receitas/ideias');
    await p.locator('h1').waitFor();
    await p.locator('h1').focus();
    const targets = [p.getByLabel(b.search), p.getByRole('radio', { name: b.meal.all })];
    for (const target of targets) {
      let reached = false;
      for (let i = 0; i < 12 && !reached; i++) {
        await p.keyboard.press('Tab');
        reached = await target.evaluate((el) => el === document.activeElement);
      }
      expect(reached).toBe(true);
    }
  } finally {
    await c.close();
  }
});
