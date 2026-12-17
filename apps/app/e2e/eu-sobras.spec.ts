import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Eu → Sobras (spec 032b). A turns the switch off and restores it, so reruns and other projects
// start from the default; B's own row must never move.
test.skip(EXTERNAL, 'needs the stored synthetic sessions and writes state');

const p = ptPT.screens.me.leftovers;

test.describe('A', () => {
  test.use({ storageState: STATE.a });

  for (const scheme of ['light', 'dark'] as const) {
    test(`switch off persists, B unaffected; axe clean in ${scheme}`, async ({
      page,
      errors,
      browser,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/eu');
      const section = page.getByRole('region', { name: p.title });
      const sw = section.getByRole('switch', { name: p.label });
      await expect(sw).toBeChecked();
      await sw.focus();
      await page.keyboard.press('Space');
      await expect(section.getByRole('status')).toContainText(p.saved);
      await expect(sw).not.toBeChecked();
      await expectNoAxeViolations(page);
      const ctxB = await browser.newContext({ storageState: STATE.b });
      try {
        const b = await ctxB.newPage();
        await b.goto('/eu');
        await expect(
          b.getByRole('region', { name: p.title }).getByRole('switch', { name: p.label }),
        ).toBeChecked();
      } finally {
        await ctxB.close();
      }
      await page.reload();
      const again = page
        .getByRole('region', { name: p.title })
        .getByRole('switch', { name: p.label });
      await expect(again).not.toBeChecked();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        page.viewportSize()?.width ?? 0,
      );
      await again.click();
      await expect(page.getByRole('region', { name: p.title }).getByRole('status')).toContainText(
        p.saved,
      );
      await expect(again).toBeChecked();
      expect(errors).toEqual([]);
    });
  }
});
