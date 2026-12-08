import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Eu → Porção habitual (spec 031b). A changes the value and restores it, so reruns and other
// projects start from the default; B's own row must never move.
test.skip(EXTERNAL, 'needs the stored synthetic sessions and writes state');

const p = ptPT.screens.me.portion;

test.describe('A', () => {
  test.use({ storageState: STATE.a });

  for (const scheme of ['light', 'dark'] as const) {
    test(`keyboard pick, saved, survives reload; axe clean in ${scheme}`, async ({
      page,
      errors,
      browser,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/eu');
      const section = page.getByRole('region', { name: p.title });
      const select = section.getByLabel(p.label);
      await expect(select).toHaveValue('1');
      expect((await select.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await select.focus();
      await select.selectOption({ label: p.options.oneHalf });
      await expect(section.getByRole('status')).toContainText(p.saved);
      await expectNoAxeViolations(page);
      // While A's value is changed, B's own row must still read the default.
      const ctxB = await browser.newContext({ storageState: STATE.b });
      try {
        const b = await ctxB.newPage();
        await b.goto('/eu');
        await expect(b.getByRole('region', { name: p.title }).getByLabel(p.label)).toHaveValue('1');
      } finally {
        await ctxB.close();
      }
      await page.reload();
      await expect(page.getByRole('region', { name: p.title }).getByLabel(p.label)).toHaveValue(
        '1.5',
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        page.viewportSize()?.width ?? 0,
      );
      await page
        .getByRole('region', { name: p.title })
        .getByLabel(p.label)
        .selectOption({ label: p.options.one });
      await expect(page.getByRole('region', { name: p.title }).getByRole('status')).toContainText(
        p.saved,
      );
      expect(errors).toEqual([]);
    });
  }
});

test.describe('A loading state', () => {
  test.use({ storageState: STATE.a });

  test('has no horizontal overflow while the GET is delayed', async ({ page }) => {
    await page.route('**/api/**/portion*', async (route) => {
      if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.goto('/eu');
    const section = page.getByRole('region', { name: p.title });
    await expect(section.getByRole('status')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );
    await expect(section.getByLabel(p.label)).toBeVisible();
  });
});

test.describe('B', () => {
  test.use({ storageState: STATE.b });

  test('keeps their own value', async ({ page }) => {
    await page.goto('/eu');
    await expect(page.getByRole('region', { name: p.title }).getByLabel(p.label)).toHaveValue('1');
  });
});
