import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, test } from './fixtures.ts';

test.skip(EXTERNAL, 'needs the stored synthetic session');
test.use({ storageState: STATE.a });

test('AC5 keyboard navigation', async ({ page, browserName }, info) => {
  test.skip(info.project.name === 'mobile-360-webkit' || browserName === 'webkit', 'Chromium only');
  await page.goto('/hoje');
  await expect(page.locator('h1')).toHaveText(ptPT.nav.today);
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: ptPT.shell.skipToContent });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#conteudo')).toBeFocused();

  const nav = page.getByRole('navigation', { name: ptPT.nav.label });
  const link = (name: string) => nav.getByRole('link', { name });
  let reached = false;
  for (let i = 0; i < 10 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await link(ptPT.nav.today).evaluate((el) => el === document.activeElement);
  }
  expect(reached).toBe(true);
  expect(
    await link(ptPT.nav.today).evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth)),
  ).toBeGreaterThanOrEqual(2);
  for (const name of [ptPT.nav.week, ptPT.nav.shopping, ptPT.nav.me]) {
    await page.keyboard.press('Tab');
    await expect(link(name)).toBeFocused();
  }
  await page.keyboard.press('Shift+Tab');
  await expect(link(ptPT.nav.shopping)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/compras$/);
  await expect(link(ptPT.nav.shopping)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('h1')).toBeFocused();
  await expect(page.locator('h1')).toHaveText(ptPT.nav.shopping);
});
