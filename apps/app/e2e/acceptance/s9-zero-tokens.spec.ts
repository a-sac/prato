import type { Page } from '@playwright/test';
import { ptPT } from '../../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from '../fixtures.ts';
import { personContext, unique } from './support.ts';

// S9 (PRD §5, spec 066a): the routine flows cost zero Claude usage. B generates a week, uses
// Compras and logs a supplement, and the browser makes no request to `/mcp` at all. Local only: it
// writes the household's synthetic data. (`GET /api/me/mcp-usage` joins this check with 015b.)
test.skip(EXTERNAL, 'needs the stored synthetic sessions and writes state');

const w = ptPT.screens.week;
const s = ptPT.screens.shopping;
const sup = ptPT.screens.supplements;

function recipe(name: string) {
  return {
    v: 1,
    name,
    servings: 2,
    meals: ['lunch', 'dinner'],
    totalMinutes: 30,
    activeMinutes: 15,
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags: ['rice'],
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
    steps: ['Passo sintético.'],
  };
}

async function generateNextWeek(page: Page): Promise<void> {
  await page.goto('/semana');
  await page.getByRole('button', { name: w.nextWeek }).click();
  await expect(page.getByRole('button', { name: w.nextWeek })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const generate = page.getByRole('button', { name: w.generate });
  const approve = page.getByRole('button', { name: w.approve });
  await expect(
    generate.or(approve).or(page.getByRole('button', { name: w.undoApprove })),
  ).toBeVisible();
  if (await generate.isVisible()) {
    await generate.click();
  } else {
    // A week from an earlier run: regenerate it, which is the same zero-token action.
    await page.getByRole('button', { name: w.regenerate }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: w.regenerate, exact: true })
      .click();
  }
  await expect(page.getByText(w.proposal, { exact: true })).toBeVisible();
}

test('B plans, shops and logs with zero /mcp requests', async ({
  browser,
  baseURL,
  extraHTTPHeaders,
}) => {
  const run = unique();
  const ctxA = await personContext({ browser, baseURL, extraHTTPHeaders, storageState: STATE.a });
  const ctxB = await personContext({
    browser,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.b,
    viewport: { width: 360, height: 640 },
  });
  const mcpRequests: string[] = [];
  ctxB.on('request', (r) => {
    if (new URL(r.url()).pathname === '/mcp') mcpRequests.push(r.url());
  });
  try {
    // Recipes are the household's: A adds a couple so the planner has something to place.
    for (let i = 0; i < 2; i++) {
      const res = await ctxA.request.post('/api/recipes', {
        headers: { origin: baseURL ?? '' },
        data: { content: recipe(`Prato S9 ${run} ${String(i)}`) },
      });
      expect(res.status()).toBe(201);
    }

    const page = await ctxB.newPage();
    // 1. "Gerar semana".
    await generateNextWeek(page);
    // Axe does not scroll: take the fixed tab bar and the sticky approve bar out of the flow.
    await page.locator('nav.fixed, div.sticky').evaluateAll((els) => {
      for (const el of els) (el as HTMLElement).style.position = 'static';
    });
    await expectNoAxeViolations(page);

    // 2. Compras: quick-add an item and tick it.
    const item = `Detergente S9 ${run}`;
    await page.goto('/compras');
    await expect(page.locator('h1')).toHaveText(ptPT.nav.shopping);
    const field = page.getByRole('combobox', { name: s.addLabel });
    await field.focus();
    await page.keyboard.type(item);
    const option = page.getByRole('option', { name: new RegExp(`Adicionar «${item}»`) });
    await expect(option).toBeVisible();
    await expect(async () => {
      await page.keyboard.press('ArrowDown');
      await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
    }).toPass({ timeout: 5000 });
    await page.keyboard.press('Enter');
    const box = page.getByRole('checkbox', { name: new RegExp(item) });
    await expect(box).toBeVisible();
    await box.focus();
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();
    await expectNoAxeViolations(page);

    // 3. Logging: B adds a supplement and marks it taken on Hoje.
    const name = `Suplemento S9 ${run}`;
    await page.goto('/eu/suplementos');
    await page.getByRole('button', { name: sup.add }).click();
    await page.getByLabel(sup.form.name).fill(name);
    await page.getByRole('button', { name: sup.form.save }).click();
    await expect(
      page.getByRole('region', { name: sup.sections.outside }).getByText(name),
    ).toBeVisible();
    await page.goto('/hoje');
    const taken = page
      .getByRole('region', { name: sup.today.title })
      .getByRole('button', { name: sup.today.takenFor.replace('{name}', name), exact: true });
    await taken.click();
    await expect(taken).toHaveAttribute('aria-pressed', 'true');
    await expectNoAxeViolations(page);

    expect(mcpRequests).toEqual([]);

    // The counter is live: a deliberate request is seen (GET answers 405, nothing else happens).
    await page.evaluate(() => fetch('/mcp').then(() => undefined));
    expect(mcpRequests).toHaveLength(1);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
