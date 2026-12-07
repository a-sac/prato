import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { USER_A, USER_B } from './users.ts';

// Eu → Rotina da casa (spec 029c). Every write is an idempotent set, so reruns are safe; the
// journey runs on `mobile-360` only (the second browser context and the shared household doc).
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const r = ptPT.screens.routine;
const MARKER = `e2e-sick-${Math.random().toString(36).slice(2, 10)}`;

const groupName = (day: string, who: string) =>
  r.pattern.group.replace('{refeicao}', r.meal.lunch).replace('{dia}', day).replace('{nome}', who);

function isoDay(offset: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

test.describe('Rotina da casa', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A sets equipment; B sets own lunch; the partner sees it', async ({ browser, baseURL }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/eu');
      await a.getByRole('main').getByRole('link', { name: r.row, exact: true }).click();
      await expect(a).toHaveURL(/\/eu\/rotina$/);
      await expect(a.locator('h1')).toHaveText(r.title);
      await expect(a.locator('h1')).toBeFocused();
      await expect(
        a.getByRole('navigation').getByRole('link', { name: ptPT.nav.me, exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      await a.getByRole('checkbox', { name: ptPT.equipment.oven }).check({ force: true });
      await expect(a.getByText(r.status.saved)).toBeVisible();
      await a.reload();
      await expect(a.getByRole('checkbox', { name: ptPT.equipment.oven })).toBeChecked();

      const b = await ctxB.newPage();
      await b.goto('/eu/rotina');
      const bGroup = b.getByRole('group', { name: groupName('segunda', USER_B.name) });
      await bGroup.getByRole('radio', { name: r.attendance.lunchbox }).check({ force: true });
      await expect(b.getByText(r.status.saved)).toBeVisible();
      // Leave the household as we found it for reruns.
      await bGroup.getByRole('radio', { name: r.attendance.home }).check({ force: true });
      await expect(b.getByText(r.status.saved)).toBeVisible();

      await a.reload();
      await expect(
        a
          .getByRole('group', { name: groupName('segunda', USER_B.name) })
          .getByRole('radio', { name: r.attendance.home }),
      ).toBeChecked();
      expect(baseURL).toBeTruthy();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test("A's private sick mode never reaches B", async ({ browser, baseURL }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    const headers = { origin: baseURL ?? '' };
    const from = isoDay(0);
    const to = isoDay(1);
    try {
      const put = await ctxA.request.post('/api/me/context/ops', {
        headers,
        data: { ops: [{ op: 'putPrivateMode', mode: { id: MARKER, kind: 'sick', from, to } }] },
      });
      expect(put.status()).toBe(200);
      // Control: A's own response carries it.
      const own = await ctxA.request.get('/api/household/context');
      expect(await own.text()).toContain(MARKER);

      const b = await ctxB.newPage();
      const bodies: string[] = [];
      b.on('response', (res) => {
        if (res.url().includes('/api/')) {
          void res.text().then(
            (x) => bodies.push(x),
            () => undefined,
          );
        }
      });
      await b.goto('/eu/rotina');
      await expect(b.getByRole('heading', { level: 2, name: r.equipment.title })).toBeVisible();
      const page = (await b.locator('body').innerText()) + (await b.title());
      expect(page).not.toContain(MARKER);
      expect(page).not.toContain(from);
      expect(bodies.length).toBeGreaterThan(0);
      for (const body of bodies) {
        expect(body).not.toContain(MARKER);
        expect(body).not.toContain(from);
      }
    } finally {
      await ctxA.request.post('/api/me/context/ops', {
        headers,
        data: { ops: [{ op: 'removePrivateMode', id: MARKER }] },
      });
      await ctxA.close();
      await ctxB.close();
    }
  });

  for (const scheme of ['light', 'dark'] as const) {
    test(`axe, no horizontal scroll and keyboard in ${scheme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ storageState: STATE.a, colorScheme: scheme });
      try {
        const page = await ctx.newPage();
        await page.goto('/eu/rotina');
        await expect(
          page.getByRole('heading', { level: 2, name: r.equipment.title }),
        ).toBeVisible();
        await expectNoAxeViolations(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          page.viewportSize()?.width ?? 0,
        );
        const oven = page.getByRole('checkbox', { name: ptPT.equipment.oven });
        const was = await oven.isChecked();
        await oven.focus();
        await page.keyboard.press('Space');
        await expect(page.getByText(r.status.saved)).toBeVisible();
        expect(await oven.isChecked()).toBe(!was);
        await page.keyboard.press('Space'); // restore
        await expect(oven).toBeChecked({ checked: was });
        const lunch = page.getByRole('group', { name: groupName('segunda', USER_A.name) });
        await lunch.getByRole('radio').first().focus();
        await page.keyboard.press('ArrowRight');
        await expect(page.getByText(r.status.saved)).toBeVisible();
        await page.keyboard.press('ArrowLeft'); // restore
      } finally {
        await ctx.close();
      }
    });
  }
});
