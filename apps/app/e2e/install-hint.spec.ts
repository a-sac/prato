import { ptPT } from '../src/i18n/pt-PT.ts';
import { STATE, expectNoAxeViolations, test, expect } from './fixtures.ts';

// 014a: the install card on Hoje (Chromium, synthetic beforeinstallprompt).
test.describe('install hint', () => {
  test.use({ storageState: STATE.a });

  test('card shows, axe clean light and dark, dismiss persists across reload', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'beforeinstallprompt is Chromium-only');
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/hoje');
    await page.evaluate(() => {
      const e = new Event('beforeinstallprompt', { cancelable: true });
      Object.assign(e, { prompt: () => Promise.resolve({}) });
      window.dispatchEvent(e);
    });
    const title = page.getByRole('heading', { name: ptPT.install.cardTitle });
    await expect(title).toBeVisible();
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expectNoAxeViolations(page);
    }
    await page.getByRole('button', { name: ptPT.install.notNow }).click();
    await expect(title).toBeHidden();
    await page.reload();
    await page.evaluate(() => {
      const e = new Event('beforeinstallprompt', { cancelable: true });
      Object.assign(e, { prompt: () => Promise.resolve({}) });
      window.dispatchEvent(e);
    });
    await expect(page.getByRole('heading', { name: ptPT.nav.today, level: 1 })).toBeVisible();
    await expect(title).toBeHidden();
  });
});
