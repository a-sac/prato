import type { Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import {
  EXTERNAL,
  ROUTES,
  STATE,
  entrarUrl,
  expect,
  expectNoAxeViolations,
  test,
} from './fixtures.ts';

const urlOf = (path: string) => new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

for (const { path, h1, auth, nav } of ROUTES) {
  test.describe(path, () => {
    // Locally, guarded routes use A's stored session. Previews have no synthetic users: there they
    // assert the guard's redirect to Entrar instead (spec 011b, 003 updates).
    if (auth && !EXTERNAL) test.use({ storageState: STATE.a });
    const redirected = auth && EXTERNAL;
    const expectedH1 = redirected ? ptPT.auth.signIn.title : h1;

    async function open(page: Page) {
      await page.goto(path);
      await expect(page).toHaveURL(urlOf(redirected ? entrarUrl(path) : path));
      await expect(page.locator('h1')).toHaveText(expectedH1);
    }

    test('AC3 renders one h1 without console errors', async ({ page, errors }) => {
      await open(page);
      await expect(page.locator('h1')).toHaveCount(1);
      await page.waitForLoadState('networkidle');
      expect(errors).toEqual([]);
    });

    for (const scheme of ['light', 'dark'] as const) {
      test(`AC4 axe clean in ${scheme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await open(page);
        // Axe does not scroll: on /semana the sticky approve bar and the fixed tab bar sit over
        // the lower cells at 360x640, so take them out of the flow (as semana.spec does).
        if (path === '/semana')
          await page.locator('nav.fixed, div.sticky').evaluateAll((els) => {
            for (const el of els) (el as HTMLElement).style.position = 'static';
          });
        await expectNoAxeViolations(page);
      });
    }

    test('AC6 360px layout', async ({ page }, info) => {
      test.skip(info.project.name === 'desktop', '360px projects only');
      await open(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );
      if (!nav || redirected) return;
      const links = page.getByRole('navigation', { name: ptPT.nav.label }).getByRole('link');
      const navEl = page.getByRole('navigation', { name: ptPT.nav.label });
      const navHeight = (await navEl.boundingBox())?.height ?? Infinity;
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

test.describe('signed in', () => {
  test.skip(EXTERNAL, 'needs the synthetic users');
  test.use({ storageState: STATE.a });

  test('AC3 / ends at /hoje', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/hoje$/);
  });

  test('AC3 reload on /semana keeps the screen (deep-link fallback)', async ({ page }) => {
    await page.goto('/semana');
    await page.reload();
    await expect(page.locator('h1')).toHaveText(ptPT.nav.week);
  });
});

test('signed out, / ends at /entrar', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(page.locator('h1')).toHaveText(ptPT.auth.signIn.title);
});
