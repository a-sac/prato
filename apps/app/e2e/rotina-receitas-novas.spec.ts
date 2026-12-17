import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Rotina da casa → Receitas novas (spec 028d AC11, e2e 4): A picks "Só os pratos da casa", then a
// regenerated week holds no "Novo" badge even with a fresh idea copy in the house. The week used is
// this one (semana.spec owns next week). The household level and the recipes it adds are restored
// at the end, so reruns and later projects see the default; this week's regenerated proposal stays
// (routes and S1 take the sticky approve bar out of the flow before axe). Synthetic data only.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const r = ptPT.screens.routine;
const w = ptPT.screens.week;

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

/** This Lisbon Monday as YYYY-MM-DD. */
function thisMonday(): string {
  const lisbon = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date());
  const d = new Date(`${lisbon}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

interface ApiWeek {
  rev: number;
  meals: { why?: string[] }[];
}

test.describe('Rotina da casa: Receitas novas', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('"Só os pratos da casa" leaves no new dish in a regenerated week; axe', async ({
    browser,
    baseURL,
  }) => {
    const ctx = await browser.newContext({
      storageState: STATE.a,
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 360, height: 640 },
    });
    const headers = { origin: baseURL ?? '' };
    const created: string[] = [];
    const ctxBody = (await (await ctx.request.get('/api/household/context')).json()) as {
      context: { novelty?: string };
    };
    const previous = ctxBody.context.novelty ?? 'balanced';
    try {
      const suffix = Math.random().toString(36).slice(2, 8);
      for (let i = 0; i < 2; i++) {
        const res = await ctx.request.post('/api/recipes', {
          headers,
          data: { content: recipe(`Casa ${suffix} ${String(i)}`) },
        });
        expect(res.status()).toBe(201);
        created.push(((await res.json()) as { id: string }).id);
      }
      // A fresh copy of an idea is a new dish for the planner (027e): with the default it may get
      // the "Novo" badge; with "Só os pratos da casa" it must not appear.
      const bank = (await (await ctx.request.get('/api/recipe-bank')).json()) as {
        items: { id: string; addedId: string | null }[];
      };
      const idea = bank.items.find((i) => i.addedId === null);
      if (idea) {
        const res = await ctx.request.post('/api/recipes', {
          headers,
          data: { fromBank: idea.id },
        });
        if (res.status() === 201) created.push(((await res.json()) as { id: string }).id);
      }

      const page = await ctx.newPage();
      await page.goto('/eu/rotina');
      await expect(page.locator('h1')).toHaveText(r.title);
      const section = page.getByRole('region', { name: r.novelty.title });
      await expect(section.getByText(r.shared)).toBeVisible();
      const none = section.getByRole('radio', { name: r.novelty.level.none });
      if (await none.isChecked()) {
        await section.getByRole('radio', { name: r.novelty.level.balanced }).check({ force: true });
        await expect(section.getByText(r.status.saved, { exact: true })).toBeVisible();
      }
      const saved = page.waitForResponse(
        (res) =>
          res.url().endsWith('/api/household/context/ops') &&
          res.request().method() === 'POST' &&
          res.ok(),
      );
      await none.focus();
      await page.keyboard.press('Space');
      await saved;
      await expect(none).toBeChecked();
      await expect(section.getByText(r.status.saved, { exact: true })).toBeVisible();
      await section.scrollIntoViewIfNeeded();
      await expectNoAxeViolations(page);
      await page.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(page);
      await page.emulateMedia({ colorScheme: 'light' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );

      // Regenerate this week through the API (Semana's UI journey is semana.spec's), then check
      // both the stored view and Semana's DOM.
      const start = thisMonday();
      const generate = async () => {
        const current = (await (await ctx.request.get(`/api/weeks/${start}`)).json()) as {
          week: ApiWeek | null;
        };
        return ctx.request.post(`/api/weeks/${start}/generate`, {
          headers,
          data: { rev: current.week?.rev ?? null },
        });
      };
      let res = await generate();
      if (res.status() === 409) res = await generate();
      expect([200, 201]).toContain(res.status());
      const { week } = (await res.json()) as { week: ApiWeek };
      expect(week.meals.length).toBeGreaterThan(0);
      expect(week.meals.filter((m) => m.why?.includes('new'))).toEqual([]);

      await page.goto('/semana');
      await expect(page.getByText(w.proposal, { exact: true })).toBeVisible();
      await expect(page.getByText(new RegExp(`Casa ${suffix}`)).first()).toBeVisible();
      await expect(page.getByText(w.badges.new, { exact: true })).toHaveCount(0);
    } finally {
      await ctx.request.post('/api/household/context/ops', {
        headers,
        data: { ops: [{ op: 'setNovelty', level: previous }] },
      });
      for (const id of created) await ctx.request.delete(`/api/recipes/${id}`, { headers });
      await ctx.close();
    }
  });
});
