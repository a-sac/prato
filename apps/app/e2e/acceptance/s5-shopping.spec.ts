import { ptPT } from '../../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from '../fixtures.ts';
import { quickAdd } from '../shopping.ts';
import { nextMonday, personContext, recipeContent, unique } from './support.ts';

// S5 (PRD §5, spec 066b): a shared list. A quick-adds "Detergente" (non-food), B ticks it and A sees
// it within 5 s of B's 200. Local only: it writes the household list. What compras.spec already
// covers is not repeated here (QuickAdd, keyboard tick, offline queue and sync on reconnect, axe in
// dark); this adds the cross-member timing, and the list made from the week (042c).
test.skip(EXTERNAL, 'needs the synthetic API and writes the household data');

test('B ticks Detergente and A sees it within 5 s', async ({
  browser,
  baseURL,
  extraHTTPHeaders,
}) => {
  const run = unique();
  const detergent = `Detergente S5 ${run}`;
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
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

// 042c: the list made from the week holds a meal item next to a quick-added "Detergente" and the
// recurring milk; B ticks the milk and A follows. Runs after S3/S4 (next week is stored); on its own it
// generates next week first. A retry finds the list already made and refreshes it through the API.
test('the generated list holds a meal item, Detergente and recurring milk (042c)', async ({
  browser,
  baseURL,
  extraHTTPHeaders,
}) => {
  const s = ptPT.screens.shopping;
  const run = unique();
  const detergent = `Detergente lista ${run}`;
  const headers = { origin: baseURL ?? '' };
  const start = nextMonday();
  const milk = `/api/products/${encodeURIComponent('food:leite-meio-gordo')}`;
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
    const recurring = await ctxA.request.patch(milk, {
      headers,
      data: { recurring: { everyWeeks: 1, qty: 1000 } },
    });
    expect(recurring.status()).toBe(200);
    const stored = (await (await ctxA.request.get(`/api/weeks/${start}`)).json()) as {
      week: unknown;
    };
    if (stored.week === null) {
      for (let i = 0; i < 5; i++) {
        const res = await ctxA.request.post('/api/recipes', {
          headers,
          data: { content: recipeContent(`Prato S5 ${run} ${String(i)}`) },
        });
        expect(res.status()).toBe(201);
      }
      const gen = await ctxA.request.post(`/api/weeks/${start}/generate`, {
        headers,
        data: { rev: null },
      });
      expect(gen.status()).toBe(201);
    }

    const a = await ctxA.newPage();
    await a.goto('/compras');
    await a.getByRole('button', { name: ptPT.screens.week.nextWeek }).click();
    const make = a
      .getByRole('button', { name: s.makeList, exact: true })
      .or(a.getByRole('button', { name: s.makeListAnyway, exact: true }));
    // Loaded: either the week has no list yet (a make button) or its rows show.
    await expect(make.or(a.getByRole('checkbox')).first()).toBeVisible({ timeout: 10_000 });
    if (await make.first().isVisible()) {
      await make.first().click();
    } else {
      // A retry: the list exists; regenerate it so this run's recurring milk is on it.
      const list = (await (await ctxA.request.get('/api/shopping')).json()) as {
        weeks: { start: string; list: { rev: number } | null }[];
      };
      const rev = list.weeks.find((w) => w.start === start)?.list?.rev ?? null;
      const res = await ctxA.request.post(`/api/shopping/${start}/generate`, {
        headers,
        data: { rev },
      });
      expect(res.status()).toBe(200);
      await a.reload();
      await a.getByRole('button', { name: ptPT.screens.week.nextWeek }).click();
    }
    const meal = new RegExp(`(${s.fromMeals}|${s.forRecipe.split(' ')[0] ?? 'Para'} )`);
    await expect(a.getByRole('checkbox', { name: meal }).first()).toBeVisible({ timeout: 10_000 });
    const milkA = a.getByRole('checkbox', { name: new RegExp(`Leite.*${s.recurringBadge}`) });
    await expect(milkA).toBeVisible();
    await quickAdd(a, detergent);

    const b = await ctxB.newPage();
    await b.goto('/compras');
    await b.getByRole('button', { name: ptPT.screens.week.nextWeek }).click();
    await expect(b.getByRole('checkbox', { name: new RegExp(detergent) })).toBeVisible({
      timeout: 10_000,
    });
    const milkB = b.getByRole('checkbox', { name: new RegExp(`Leite.*${s.recurringBadge}`) });
    await expect(milkB).toBeVisible();
    if (!(await milkB.isChecked())) await milkB.click();
    await expect(milkA).toBeChecked({ timeout: 5000 });
    await expectNoAxeViolations(a);
  } finally {
    await ctxA.request.patch(milk, { headers, data: { recurring: null } });
    await ctxA.close();
    await ctxB.close();
  }
});
