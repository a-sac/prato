import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Semana (spec 033c/033c1/033d): against the real /api/weeks. A generates next week, both members
// see the shared meals, A swaps a shared meal with the keyboard (B sees it) and undoes it, A
// approves ("Falta B aprovar"), B approves, axe at 360px. Synthetic data only.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const w = ptPT.screens.week;

function recipe(name: string, meals: string[], tags: string[], totalMinutes = 30) {
  return {
    v: 1,
    name,
    servings: 2,
    meals,
    totalMinutes,
    activeMinutes: Math.min(15, totalMinutes),
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags,
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
    steps: ['Passo sintético.'],
  };
}

/** The day label DayCard renders (same Intl options). */
const dayLabel = (date: string) =>
  new Intl.DateTimeFormat('pt-PT', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  }).format(Date.parse(`${date}T00:00:00Z`));

interface ApiWeek {
  rev: number;
  members: { id: string; isSelf: boolean }[];
  meals: {
    key: string;
    eaters: string[];
    date: string;
    meal: 'lunch' | 'dinner';
    kind: string;
    recipeId?: string | null;
  }[];
}
async function apiWeek(
  ctx: { request: { get: (u: string) => Promise<{ json: () => Promise<unknown> }> } },
  start: string,
) {
  return ((await (await ctx.request.get(`/api/weeks/${start}`)).json()) as { week: ApiWeek }).week;
}

/** Next Lisbon Monday as YYYY-MM-DD. */
function nextMonday(): string {
  const lisbon = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date());
  const d = new Date(`${lisbon}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() + 7 - dow);
  return d.toISOString().slice(0, 10);
}

test.describe('semana', () => {
  test('A generates, both see shared meals, both approve; axe at 360px', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const ctx = async (state: string) =>
      browser.newContext({
        storageState: state,
        ...(baseURL ? { baseURL } : {}),
        ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        // The project's real phone size: the sticky action bar and the nav must not cover content.
        viewport: { width: 360, height: 640 },
      });
    const a = await ctx(STATE.a);
    const b = await ctx(STATE.b);
    const headers = { origin: baseURL ?? '' };
    const created: string[] = [];
    try {
      const suffix = Math.random().toString(36).slice(2, 8);
      // Few recipes on purpose: the planner repeats dishes, and routes.spec's /receitas axe runs on
      // the same list at 360 x 640, where a 6th row sits under the sticky add link.
      for (let i = 0; i < 2; i++) {
        const res = await a.request.post('/api/recipes', {
          headers,
          data: { content: recipe(`Prato ${suffix} ${String(i)}`, ['lunch', 'dinner'], ['rice']) },
        });
        expect(res.status()).toBe(201);
        created.push(((await res.json()) as { id: string }).id);
      }

      const breakfastName = `Pequeno ${suffix}`;
      const bres = await a.request.post('/api/recipes', {
        headers,
        // Breakfast is a tag, not a meal: `meals` holds only lunch/dinner, so a breakfast recipe has
        // none. Personal slots only take quick recipes (PERSONAL_LIMITS.maxMinutes, 20 min).
        data: { content: recipe(breakfastName, [], ['breakfast'], 10) },
      });
      expect(bres.status()).toBe(201);
      created.push(((await bres.json()) as { id: string }).id);

      const start = nextMonday();

      const pa = await a.newPage();
      await pa.goto('/semana');
      await pa.getByRole('button', { name: w.nextWeek }).click();
      await expect(pa.getByRole('button', { name: w.nextWeek })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const generate = pa.getByRole('button', { name: w.generate });
      const approve = pa.getByRole('button', { name: w.approve });
      // The week loads first: the empty state (fresh DB: click "Gerar semana") or a stored proposal
      // (a retry on the same server, possibly already approved: go through the regenerate confirm,
      // which also proves "Manter esta semana" leaves it alone and clears any approvals).
      await expect(
        generate.or(approve).or(pa.getByRole('button', { name: w.undoApprove })),
      ).toBeVisible();
      if (await generate.isVisible()) {
        await generate.click();
      } else {
        await pa.getByRole('button', { name: w.regenerate }).click();
        await pa.getByRole('button', { name: w.regenerateKeep }).click();
        await expect(pa.getByRole('alertdialog')).toBeHidden();
        await pa.getByRole('button', { name: w.regenerate }).click();
        await pa
          .getByRole('alertdialog')
          .getByRole('button', { name: w.regenerate, exact: true })
          .click();
      }
      await expect(pa.getByText(w.proposal, { exact: true })).toBeVisible();
      await expect(approve).toBeVisible();
      // The shared meals, an attendance chip and A's own breakfast.
      await expect(pa.getByText(new RegExp(`Prato ${suffix}`)).first()).toBeVisible();
      await expect(pa.getByText(/: (Casa|Fora|Marmita)$/).first()).toBeVisible();
      // Spec 033 AC1/AC3: without a plan a person gets breakfast + afternoon snack; with an active plan
      // the personal slots are the plan's own. plano.spec may have activated an (empty) plan for A on
      // this shared server, and then there is rightly no own-meals section.
      const planBody = (await (await a.request.get('/api/me/plan')).json()) as {
        active: unknown;
      };
      if (planBody.active === null) {
        await expect(pa.getByRole('heading', { name: w.yours }).first()).toBeVisible();
        await expect(pa.getByText(breakfastName).first()).toBeVisible();
      } else {
        await expect(pa.getByRole('heading', { name: w.yours })).toHaveCount(0);
      }
      // Axe does not scroll: take the fixed tab bar and the sticky approve bar out of the flow so
      // neither covers a button.
      const floating = pa.locator('nav.fixed, div.sticky');
      await floating.evaluateAll((els) => {
        for (const el of els) (el as HTMLElement).style.position = 'static';
      });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });
      await floating.evaluateAll((els) => {
        for (const el of els) (el as HTMLElement).style.position = '';
      });
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );

      const body = (await (await a.request.get(`/api/weeks/${start}`)).json()) as {
        week: { members: { displayName: string; isSelf: boolean }[] };
      };
      const other = body.week.members.find((m) => !m.isSelf)?.displayName ?? '';
      expect(other).not.toBe('');

      // B sees the same shared meals.
      const pb = await b.newPage();
      await pb.goto('/semana');
      await pb.getByRole('button', { name: w.nextWeek }).click();
      await expect(pb.getByText(w.proposal, { exact: true })).toBeVisible();
      await expect(pb.getByText(new RegExp(`Prato ${suffix}`)).first()).toBeVisible();
      await expect(pb.getByText(/: (Casa|Fora|Marmita)$/).first()).toBeVisible();
      // A's personal meals staying hidden from B is covered by the weeks contract tests (033b).

      // 033d: A swaps a shared meal with the keyboard only; B sees it; A undoes it.
      const before = await apiWeek(a, start);
      const cell = before.meals.find((m) => m.kind === 'shared' && m.recipeId);
      expect(cell).toBeDefined();
      if (!cell) throw new Error('no shared meal');
      const mealName = (cell.meal === 'lunch' ? w.lunch : w.dinner).toLocaleLowerCase('pt-PT');
      const swapFor = w.swap.swapFor
        .replace('{meal}', mealName)
        .replace('{day}', dayLabel(cell.date));
      await pa.getByRole('button', { name: swapFor, exact: true }).focus();
      await pa.keyboard.press('Enter');
      const sheet = pa.getByRole('dialog', { name: w.swap.title });
      await expect(sheet).toBeVisible();
      const option = sheet.getByRole('button', { name: new RegExp(`Prato ${suffix}`) }).first();
      await expect(option).toBeVisible();
      await expectNoAxeViolations(pa);
      await option.focus();
      await pa.keyboard.press('Enter');
      await expect(sheet).toBeHidden();
      await expect(pa.getByText(w.swap.swapped)).toBeVisible();
      const swapped = (await apiWeek(b, start)).meals.find((m) => m.key === cell.key);
      expect(swapped?.recipeId).toBeTruthy();
      expect(swapped?.recipeId).not.toBe(cell.recipeId);
      await pa.getByRole('button', { name: w.swap.undo }).focus();
      await pa.keyboard.press('Enter');
      await expect(pa.getByText(w.swap.swapped)).toBeHidden();
      await expect
        .poll(async () => (await apiWeek(b, start)).meals.find((m) => m.key === cell.key)?.recipeId)
        .toBe(cell.recipeId);

      // 036c: A adds guests to the same shared meal; B sees the chip (and no button on A's own
      // individual cells); A undoes it.
      const guestsLabel = w.guests.openFor
        .replace('{meal}', mealName)
        .replace('{day}', dayLabel(cell.date));
      await pa.getByRole('button', { name: guestsLabel, exact: true }).focus();
      await pa.keyboard.press('Enter');
      const gsheet = pa.getByRole('dialog', { name: w.guests.title });
      await expect(gsheet).toBeVisible();
      // Escape dismisses the sheet and returns focus to the opener.
      await pa.keyboard.press('Escape');
      await expect(gsheet).toBeHidden();
      await expect(pa.locator(`[data-guests-key="${cell.key}"]`)).toBeFocused();
      await pa.keyboard.press('Enter');
      await expect(gsheet).toBeVisible();
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });
      await gsheet.getByLabel(w.guests.adults).selectOption('2');
      await gsheet.getByLabel(w.guests.children).selectOption('1');
      await gsheet.getByLabel(w.guests.note).fill('Jantar de anos');
      await gsheet.getByRole('button', { name: w.guests.save }).click();
      await expect(gsheet).toBeHidden();
      const chip = 'Convidados: 2 adultos e 1 criança · Jantar de anos';
      await expect(pa.getByText(chip)).toBeVisible();
      // Guests chip plus both buttons must not overflow at 360px, nor with doubled text.
      const noOverflow = async () => {
        const width = await pa.evaluate(() => document.documentElement.scrollWidth);
        expect(width).toBeLessThanOrEqual(360);
      };
      await noOverflow();
      // Set via CSSOM: the CSP blocks injected <style> tags, not script-set styles.
      await pa.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await noOverflow();
      await pa.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
      await pb.reload();
      await pb.getByRole('button', { name: w.nextWeek }).click();
      await expect(pb.getByText(chip)).toBeVisible();
      // B has no guests button on A's individual cells.
      const bView = await apiWeek(b, start);
      const bSelf = bView.members.find((m) => m.isSelf)?.id;
      for (const m of bView.meals.filter((c) => c.kind === 'individual' && c.eaters[0] !== bSelf)) {
        await expect(pb.locator(`[data-guests-key="${m.key}"]`)).toHaveCount(0);
      }
      // A never reloaded, so the undo note is still on screen.
      await pa.getByRole('button', { name: w.guests.undo }).click();
      await expect(pa.getByText(chip)).toBeHidden();

      // A approves: waiting for B.
      await pa.getByRole('button', { name: w.approve }).click();
      await expect(pa.getByText(new RegExp(`Falta ${other} aprovar`))).toBeVisible();
      await expect(pa.getByRole('button', { name: w.undoApprove })).toBeVisible();

      // B approves: the week is approved (B's screen polls; reload to avoid waiting 10 s).
      await pb.reload();
      await pb.getByRole('button', { name: w.nextWeek }).click();
      await pb.getByRole('button', { name: w.approve }).click();
      await expect(pb.getByText(w.approved)).toBeVisible();
      // The sticky action bar (with its tabbable undo button) overlaps whichever day-card swap
      // button sits under it at the current scroll position, which axe's target-size reports as
      // partially obscured. Scan at the page end, where the bar rests in its own place in the flow.
      await pb.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
      });
      await pb.waitForTimeout(100);
      await expectNoAxeViolations(pb);
      await pb.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pb);
    } finally {
      // Leave the shared list as it was (routes.spec's /receitas axe runs on it).
      for (const id of created) await a.request.delete(`/api/recipes/${id}`, { headers });
      await a.close();
      await b.close();
    }
  });
});
