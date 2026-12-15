import type { Page } from '@playwright/test';
import { ptPT } from '../../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from '../fixtures.ts';
import { personContext, unique } from './support.ts';

// S5 (PRD §5, spec 066b): a shared list. A quick-adds "Detergente" (non-food), B ticks it and A sees
// it within 5 s of B's 200; a tick made offline syncs on reconnect. Local only: it writes the
// household list. The meal items and the recurring milk need the list generation from the week
// (042c), the fixme below.
test.skip(EXTERNAL, 'needs the synthetic API and writes the household data');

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

test('B ticks Detergente and A sees it within 5 s; an offline tick syncs on reconnect', async ({
  browser,
  baseURL,
  extraHTTPHeaders,
}) => {
  const run = unique();
  const detergent = `Detergente S5 ${run}`;
  const offline = `Esponja S5 ${run}`;
  const phone = { width: 360, height: 640 };
  const ctxA = await personContext({
    browser,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.a,
    viewport: phone,
  });
  const ctxB = await personContext({
    browser,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.b,
    viewport: phone,
  });
  try {
    const a = await ctxA.newPage();
    await a.goto('/compras');
    await expect(a.locator('h1')).toHaveText(ptPT.nav.shopping);
    await quickAdd(a, detergent);

    const b = await ctxB.newPage();
    await b.goto('/compras');
    const boxB = b.getByRole('checkbox', { name: new RegExp(detergent) });
    await expect(boxB).toBeVisible({ timeout: 10_000 });
    const boxA = a.getByRole('checkbox', { name: new RegExp(detergent) });
    await expect(boxA).not.toBeChecked();

    // B ticks; A's screen follows within 5 s of the server's 200 (A polls every 3 s).
    const saved = b.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === '/api/shopping/ops' &&
        res.request().method() === 'POST' &&
        res.status() === 200,
    );
    await boxB.click();
    await saved;
    await expect.poll(() => boxA.isChecked(), { timeout: 5000 }).toBe(true);
    await expectNoAxeViolations(a);

    // Offline: A adds, goes offline and ticks; "Por sincronizar", then B sees it on reconnect.
    await quickAdd(a, offline);
    const boxBOff = b.getByRole('checkbox', { name: new RegExp(offline) });
    await expect(boxBOff).toBeVisible({ timeout: 10_000 });
    await ctxA.setOffline(true);
    await a.getByRole('checkbox', { name: new RegExp(offline) }).click();
    await expect(a.getByText(fmt(s.pending, { n: 1 }))).toBeVisible();
    await expect(boxBOff).not.toBeChecked();
    await expectNoAxeViolations(a);
    await ctxA.setOffline(false);
    await expect(a.getByText(fmt(s.pending, { n: 1 }))).toHaveCount(0, { timeout: 15_000 });
    await expect(boxBOff).toBeChecked({ timeout: 10_000 });
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

// Deferred (docs/backlog.md 042c): "Fazer lista da semana" has no server route yet, so a list
// holding a meal item next to "Detergente" and a recurring milk cannot be generated.
test.fixme('the generated list holds a meal item, Detergente and recurring milk (042c)', () => {
  // 1. Recurring milk: PATCH /api/products/food:leite-meio-gordo { recurring: { everyWeeks: 1, qty: 1000 } }.
  // 2. Approve next week, "Fazer lista da semana", quick-add "Detergente".
  // 3. Expect a "Refeições" item, "Detergente" and milk ("Recorrente"); B ticks each, A follows.
});
