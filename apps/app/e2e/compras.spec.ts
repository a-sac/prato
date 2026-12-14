import type { Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Compras (spec 042d) against the real /api/shopping: QuickAdd, check-off by keyboard, B seeing
// A's change within a poll, the week switch, axe at 360px in light and dark. "Fazer lista" needs
// the week flow of 042c and is not covered here. Synthetic data only.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const s = ptPT.screens.shopping;
const fmt = (tpl: string, vars: Record<string, string | number>) =>
  tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));

async function quickAdd(page: Page, name: string): Promise<void> {
  const field = page.getByRole('combobox', { name: s.addLabel });
  await field.focus();
  await page.keyboard.type(name);
  const option = page.getByRole('option', { name: new RegExp(`Adicionar «${name}»`) });
  await expect(option).toBeVisible();
  await expect(async () => {
    await page.keyboard.press('ArrowDown');
    await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
  }).toPass({ timeout: 5000 });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('checkbox', { name: new RegExp(name) })).toBeVisible();
}

test.describe('Compras', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A adds and ticks an item by keyboard, B sees it; week switch; axe', async ({
    browser,
  }, testInfo) => {
    // The server's in-memory DB is shared by every project and retry: a fresh name each time.
    const run = `${String(testInfo.repeatEachIndex)} ${String(testInfo.retry)}`;
    const NAME = `Zzteste compras ${testInfo.project.name.replaceAll('-', ' ')} ${run}`;
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras');
      await expect(a.locator('h1')).toHaveText(ptPT.nav.shopping);

      const field = a.getByRole('combobox', { name: s.addLabel });
      await expect(field).toBeVisible();
      await field.focus();
      await a.keyboard.type(NAME);
      const option = a.getByRole('option', { name: new RegExp(`Adicionar «${NAME}»`) });
      await expect(option).toBeVisible();
      await expect(async () => {
        await a.keyboard.press('ArrowDown');
        await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
      }).toPass({ timeout: 5000 });
      await a.keyboard.press('Enter');
      const boxA = a.getByRole('checkbox', { name: new RegExp(NAME) });
      await expect(boxA).toBeVisible();
      await expect(boxA).not.toBeChecked();

      const b = await ctxB.newPage();
      await b.goto('/compras');
      const boxB = b.getByRole('checkbox', { name: new RegExp(NAME) });
      await expect(boxB).toBeVisible({ timeout: 10_000 });

      await boxA.focus();
      await a.keyboard.press('Space');
      await expect(boxA).toBeChecked();
      await expect(boxB).toBeChecked({ timeout: 10_000 });

      const next = a.getByRole('button', { name: ptPT.screens.week.nextWeek });
      await next.click();
      await expect(next).toHaveAttribute('aria-pressed', 'true');
      await a.getByRole('button', { name: ptPT.screens.week.thisWeek }).click();
      await expect(a.getByRole('checkbox', { name: new RegExp(NAME) })).toBeVisible();

      const overflow = await a.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow).toBe(false);
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('A selects two rows, marks them at home and undoes; B follows; axe with the bar open', async ({
    browser,
  }, testInfo) => {
    const run = `${String(testInfo.repeatEachIndex)} ${String(testInfo.retry)}`;
    const tag = `${testInfo.project.name.replaceAll('-', ' ')} ${run}`;
    const N1 = `Zzsel uma ${tag}`;
    const N2 = `Zzsel duas ${tag}`;
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras');
      await expect(a.locator('h1')).toHaveText(ptPT.nav.shopping);
      await quickAdd(a, N1);
      await quickAdd(a, N2);
      const b = await ctxB.newPage();
      await b.goto('/compras');
      await expect(b.getByRole('checkbox', { name: new RegExp(N1) })).toBeVisible({
        timeout: 10_000,
      });
      await expect(b.getByRole('checkbox', { name: new RegExp(N2) })).toBeVisible();

      await a.getByRole('button', { name: s.select }).click();
      await a.getByRole('checkbox', { name: fmt(s.selectItem, { name: N1 }) }).click();
      await a.getByRole('checkbox', { name: fmt(s.selectItem, { name: N2 }) }).click();
      const bar = a.getByRole('group', { name: s.actionBar });
      await expect(bar).toBeVisible();

      const overflow = () =>
        a.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
      expect(await overflow()).toBe(false);
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      expect(await overflow()).toBe(false);
      await a.emulateMedia({ colorScheme: 'light' });

      await bar.getByRole('button', { name: s.markAtHome }).click();
      await expect(b.getByRole('checkbox', { name: new RegExp(N1) })).toHaveCount(0, {
        timeout: 10_000,
      });
      await expect(b.getByRole('checkbox', { name: new RegExp(N2) })).toHaveCount(0);

      await a.getByRole('button', { name: ptPT.screens.routine.undo }).click();
      await expect(a.getByRole('checkbox', { name: new RegExp(N1) })).toBeVisible();
      await expect(b.getByRole('checkbox', { name: new RegExp(N1) })).toBeVisible({
        timeout: 10_000,
      });
      await expect(b.getByRole('checkbox', { name: new RegExp(N2) })).toBeVisible();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('A ticks two rows offline, sees "Por sincronizar (2)" and the queue on the phone; back online B sees both', async ({
    browser,
  }, testInfo) => {
    const run = `${String(testInfo.repeatEachIndex)} ${String(testInfo.retry)}`;
    const tag = `${testInfo.project.name.replaceAll('-', ' ')} ${run}`;
    const N1 = `Zzoff uma ${tag}`;
    const N2 = `Zzoff duas ${tag}`;
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras');
      await expect(a.locator('h1')).toHaveText(ptPT.nav.shopping);
      await quickAdd(a, N1);
      await quickAdd(a, N2);
      const b = await ctxB.newPage();
      await b.goto('/compras');
      await expect(b.getByRole('checkbox', { name: new RegExp(N1) })).toBeVisible({
        timeout: 10_000,
      });
      await expect(b.getByRole('checkbox', { name: new RegExp(N2) })).toBeVisible();

      await ctxA.setOffline(true);
      await a.getByRole('checkbox', { name: new RegExp(N1) }).click();
      await a.getByRole('checkbox', { name: new RegExp(N2) }).click();
      await expect(a.getByText(fmt(s.pending, { n: 2 }))).toBeVisible();
      await expect(a.getByRole('checkbox', { name: new RegExp(N1) })).toBeChecked();
      await expect(a.getByRole('checkbox', { name: new RegExp(N2) })).toBeChecked();

      // The queue is kept on the phone (IndexedDB), not only in memory.
      const queued = await a.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const open = indexedDB.open('prato-offline');
            open.onerror = () => {
              reject(new Error('idb_open_failed'));
            };
            open.onsuccess = () => {
              const req = open.result
                .transaction('kv', 'readonly')
                .objectStore('kv')
                .get('shopping.v1');
              req.onsuccess = () => {
                const rec = JSON.parse(String(req.result)) as { ops: unknown[] };
                resolve(rec.ops.length);
              };
              req.onerror = () => {
                reject(new Error('idb_read_failed'));
              };
            };
          }),
      );
      expect(queued).toBe(2);

      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });

      await ctxA.setOffline(false);
      await expect(a.getByText(fmt(s.pending, { n: 2 }))).toHaveCount(0, { timeout: 15_000 });
      await expect(b.getByRole('checkbox', { name: new RegExp(N1) })).toBeChecked({
        timeout: 10_000,
      });
      await expect(b.getByRole('checkbox', { name: new RegExp(N2) })).toBeChecked();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
