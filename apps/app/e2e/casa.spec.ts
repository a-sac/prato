import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { USER_A, USER_B } from './users.ts';

// Eu → Casa (spec 012e) for the seeded household: A (owner) and B (partner) are already full, so
// neither sees an invite panel. Read-only: nothing here changes state, so it runs on every project.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const casa = ptPT.screens.household.home;

test.describe('owner A', () => {
  test.use({ storageState: STATE.a });

  for (const scheme of ['light', 'dark'] as const) {
    test(`Eu → Casa: members, rename, no panel (full); axe clean in ${scheme}`, async ({
      page,
      errors,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/eu');
      const row = page.getByRole('main').getByRole('link', { name: casa.title, exact: true });
      expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await row.click();
      await expect(page).toHaveURL(/\/eu\/casa$/);
      await expect(page.locator('h1')).toHaveText(casa.title);
      await expect(page.locator('h1')).toBeFocused();
      await expect(
        page.getByRole('navigation').getByRole('link', { name: ptPT.nav.me, exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      const members = page.getByRole('list', { name: casa.members });
      await expect(members).toContainText(`${USER_A.name} ${casa.self}`);
      await expect(members).toContainText(USER_B.name);
      await expect(page.getByLabel(ptPT.screens.household.rename.label)).toBeVisible();
      await expect(
        page.getByRole('heading', { name: ptPT.screens.household.invite.title }),
      ).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(USER_B.email);
      // 012f: the switch rows and Medidas radios are ≥ 44 px and part of the axe run.
      const sharing = ptPT.screens.household.sharing;
      await expect(page.getByRole('heading', { name: sharing.title, exact: true })).toBeVisible();
      for (const label of [sharing.plan.label, sharing.personalMeals.label]) {
        const row = page
          .getByRole('switch', { name: label, exact: true })
          .locator('xpath=ancestor::label');
        expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      await expect(page.getByRole('group', { name: sharing.measurements.legend })).toBeVisible();
      await expectNoAxeViolations(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        page.viewportSize()?.width ?? 0,
      );
      await page.getByRole('main').getByRole('link', { name: casa.back, exact: true }).click();
      await expect(page).toHaveURL(/\/eu$/);
      expect(errors).toEqual([]);
    });
  }
});

test.describe('partner B', () => {
  test.use({ storageState: STATE.b });

  test('no invite panel, no rename field, no email of A; axe clean', async ({ page, errors }) => {
    await page.goto('/eu/casa');
    await expect(page.locator('h1')).toHaveText(casa.title);
    const members = page.getByRole('list', { name: casa.members });
    await expect(members).toContainText(`${USER_B.name} ${casa.self}`);
    await expect(members).toContainText(casa.owner);
    await expect(
      page.getByRole('heading', { name: ptPT.screens.household.invite.title }),
    ).toHaveCount(0);
    await expect(page.getByLabel(ptPT.screens.household.rename.label)).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(USER_A.email);
    await expectNoAxeViolations(page);
    expect(errors).toEqual([]);
  });
});
