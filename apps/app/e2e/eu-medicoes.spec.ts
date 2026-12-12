import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Eu → Medições and Perfil para estimativas (spec 025b2): add a weight, save the profile, see the
// range card with its label, toggle the dietitian-review switch. Synthetic values only. One
// journey per server run: the projects share A's data.
test.skip(EXTERNAL, 'needs the stored synthetic sessions and writes state');

const m = ptPT.screens.body.measurements;
const e = ptPT.screens.body.estimates;

test.use({ storageState: STATE.a });

test('entry → estimate → review, axe clean and no overflow at 360px', async ({
  page,
  errors,
}, info) => {
  test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
  const noOverflow = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );
  };

  await page.goto('/eu/medicoes');
  await expect(page.getByRole('heading', { level: 1, name: m.title })).toBeVisible();
  await page.getByRole('button', { name: m.add }).click();
  await expect(page.getByLabel(m.date)).toBeFocused();
  await page.getByLabel(m.weight).fill('80,5');
  await page.getByRole('button', { name: m.save }).click();
  await expect(page.getByText(m.saved)).toBeVisible();
  await expect(page.getByText(/80,5 kg/).first()).toBeVisible();
  await noOverflow();
  await expectNoAxeViolations(page);

  await page.goto('/eu/estimativas');
  await expect(page.getByRole('heading', { level: 1, name: e.title })).toBeVisible();
  await page.getByLabel(e.form.sex).selectOption({ label: e.form.sexMale });
  await page.getByLabel(e.form.birthYear).fill('1990');
  await page.getByLabel(e.form.height).fill('180');
  await page.getByLabel(e.form.activity).selectOption({ label: e.form.activitySeated });
  await page.getByRole('button', { name: e.form.save }).click();
  await expect(page.getByText(e.form.saved)).toBeVisible();
  await expect(page.getByText(e.card.label)).toBeVisible();
  await expect(page.getByText(/\d+–\d+ kcal/).first()).toBeVisible();

  const sw = page.getByRole('switch', { name: e.card.reviewed });
  // The whole label row is the tap target (SwitchField, DR-41), not the 24 px native control.
  const row = page.locator('label').filter({ has: sw });
  expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await sw.click();
  await expect(sw).toBeChecked();
  await sw.click();
  await expect(sw).not.toBeChecked();
  await noOverflow();
  await expectNoAxeViolations(page);
  expect(errors).toEqual([]);
});
