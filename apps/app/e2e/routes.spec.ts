import { ptPT } from '../src/i18n/pt-PT.ts';
import { ROUTES, expect, expectNoAxeViolations, test } from './fixtures.ts';

for (const { path, h1 } of ROUTES) {
  test.describe(path, () => {
    test('AC3 renders one h1 without console errors', async ({ page, errors }) => {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(h1);
      await expect(page.locator('h1')).toHaveCount(1);
      await page.waitForLoadState('networkidle');
      expect(errors).toEqual([]);
    });

    for (const scheme of ['light', 'dark'] as const) {
      test(`AC4 axe clean in ${scheme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(path);
        await expect(page.locator('h1')).toHaveText(h1);
        await expectNoAxeViolations(page);
      });
    }

    test('AC6 360px layout', async ({ page }, info) => {
      test.skip(info.project.name === 'desktop', '360px projects only');
      await page.goto(path);
      await expect(page.locator('h1')).toHaveText(h1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );
      if (path === '/qualquer/rota') return; // not-found has no bottom nav
      const links = page.getByRole('navigation', { name: ptPT.nav.label }).getByRole('link');
      const nav = page.getByRole('navigation', { name: ptPT.nav.label });
      const navHeight = (await nav.boundingBox())?.height ?? Infinity;
      for (const link of await links.all()) {
        const box = await link.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(44);
        expect(box?.height).toBeGreaterThanOrEqual(44);
        expect(await link.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        expect(await link.locator('span').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
          true,
        );
      }
      {
        const pad = await page
          .locator('main')
          .evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
        expect(pad).toBeGreaterThanOrEqual(navHeight);
      }
    });
  });
}

test('AC3 / ends at /hoje', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/hoje$/);
});

test('AC3 reload on /semana keeps the screen (deep-link fallback)', async ({ page }) => {
  await page.goto('/semana');
  await page.reload();
  await expect(page.locator('h1')).toHaveText(ptPT.nav.week);
});
