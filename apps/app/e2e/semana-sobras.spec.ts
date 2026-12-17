import { ptPT } from '../src/i18n/pt-PT.ts';
import type { Page } from '@playwright/test';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { USER_A } from './users.ts';

// Semana leftover labels (spec 032d): with A's lunches set to lunch box, a generated week shows
// "Sobras do jantar de …" with the "Sobras" badge on A's lunch box and "Fazer a mais" on the dinner
// that cooks for it. 360 px, axe (contrast on) in light and dark. B sees the week in a second
// context. Synthetic data only; A's routine is restored afterwards.
test.skip(EXTERNAL, 'needs the stored synthetic sessions and writes state');

const w = ptPT.screens.week;
const r = ptPT.screens.routine;
const days = Object.values(ptPT.weekdays.inName);

const lunchGroup = (page: Page, day: string) =>
  page.getByRole('group', {
    name: new RegExp(`^${r.meal.lunch} de ${day}, ${USER_A.name}`),
  });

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
    // A lunch box only takes a packable dish, so its leftover source must be packable too (032a AC2).
    tags: ['rice', 'packable'],
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
    steps: ['Passo sintético.'],
  };
}

test('A lunch box days show the Sobras label and Fazer a mais; axe light and dark', async ({
  browser,
  baseURL,
  extraHTTPHeaders,
}, info) => {
  test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
  test.slow(); // seven routine saves, generation, two axe passes and the restore
  const open = async (state: string) =>
    browser.newContext({
      storageState: state,
      ...(baseURL ? { baseURL } : {}),
      ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
      viewport: { width: 360, height: 640 },
    });
  const a = await open(STATE.a);
  const b = await open(STATE.b);
  const original = new Map<string, string>();
  const pa = await a.newPage();
  try {
    const suffix = Math.random().toString(36).slice(2, 8);
    for (let i = 0; i < 3; i++) {
      const res = await a.request.post('/api/recipes', {
        headers: { origin: baseURL ?? '' },
        data: { content: recipe(`Sobra ${suffix} ${String(i)}`) },
      });
      expect(res.status()).toBe(201);
    }

    await pa.goto('/eu/rotina');
    const radios = Object.values(r.attendance);
    for (const day of days) {
      const group = lunchGroup(pa, day);
      for (const name of radios) {
        if (await group.getByRole('radio', { name, exact: true }).isChecked()) {
          original.set(day, name);
        }
      }
      const box = group.getByRole('radio', { name: r.attendance.lunchbox, exact: true });
      if (!(await box.isChecked())) {
        const saved = pa.waitForResponse(
          (res) =>
            res.url().endsWith('/api/household/context/ops') &&
            res.request().method() === 'POST' &&
            res.ok(),
        );
        await box.check({ force: true });
        await saved;
      }
    }

    await pa.goto('/semana');
    await pa.getByRole('button', { name: w.nextWeek }).click();
    const generate = pa.getByRole('button', { name: w.generate });
    await expect(generate.or(pa.getByRole('button', { name: w.regenerate }))).toBeVisible();
    if (await generate.isVisible()) {
      await generate.click();
    } else {
      await pa.getByRole('button', { name: w.regenerate }).click();
      await pa
        .getByRole('alertdialog')
        .getByRole('button', { name: w.regenerate, exact: true })
        .click();
    }
    await expect(pa.getByText(w.proposal, { exact: true })).toBeVisible();

    // The label and badge share one day card with the lunch box row; "Fazer a mais" sits in the
    // day card of the dinner that cooks for it (a different card from the leftover row).
    const origin = /^Sobras do (jantar|almoço) de /;
    const leftoverCard = pa.locator('section').filter({ has: pa.getByText(origin) });
    await expect(leftoverCard.first().getByText(w.leftover, { exact: true })).toBeVisible();
    const cookCard = pa.locator('section').filter({ has: pa.getByText(/^Fazer a mais: /) });
    await expect(cookCard.first().getByText(/^Fazer a mais: /)).toBeVisible();

    const floating = pa.locator('nav.fixed, div.sticky');
    await floating.evaluateAll((els) => {
      for (const el of els) (el as HTMLElement).style.position = 'static';
    });
    for (const scheme of ['light', 'dark'] as const) {
      await pa.emulateMedia({ colorScheme: scheme });
      await expectNoAxeViolations(pa);
    }
    await pa.emulateMedia({ colorScheme: 'light' });
    await floating.evaluateAll((els) => {
      for (const el of els) (el as HTMLElement).style.position = '';
    });
    expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    // B reads the same week: A's lunch box row shows only what B may see, never a broken layout.
    const pbPage = await b.newPage();
    await pbPage.goto('/semana');
    await pbPage.getByRole('button', { name: w.nextWeek }).click();
    await expect(pbPage.getByText(w.proposal, { exact: true })).toBeVisible();
    // B sees the badge and the origin line together on the same day card (the root is visible to B),
    // and never a badge without its origin line.
    const bBadges = pbPage.getByText(w.leftover, { exact: true });
    const bOrigins = pbPage.getByText(origin);
    expect(await bBadges.count()).toBe(await bOrigins.count());
    await expect(
      pbPage
        .locator('section')
        .filter({ has: bOrigins.first() })
        .getByText(w.leftover, { exact: true })
        .first(),
    ).toBeVisible();
    expect(await pbPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
  } finally {
    // Leave A's routine as found.
    await pa.goto('/eu/rotina');
    for (const [day, name] of original) {
      const radio = lunchGroup(pa, day).getByRole('radio', { name, exact: true });
      if (!(await radio.isChecked())) {
        const saved = pa.waitForResponse(
          (res) =>
            res.url().endsWith('/api/household/context/ops') &&
            res.request().method() === 'POST' &&
            res.ok(),
        );
        await radio.check({ force: true });
        await saved;
      }
    }
    await a.close();
    await b.close();
  }
});
