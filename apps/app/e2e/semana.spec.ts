import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Semana (spec 033c/033c1): against the real /api/weeks. A generates next week, both members see
// the shared meals, A approves ("Falta B aprovar"), B approves, axe at 360px. Synthetic data only.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const w = ptPT.screens.week;

function recipe(name: string, meals: string[], tags: string[]) {
  return {
    v: 1,
    name,
    servings: 2,
    meals,
    totalMinutes: 30,
    activeMinutes: 15,
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags,
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
    steps: ['Passo sintético.'],
  };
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
        // Tall enough that the sticky action bar and the nav never cover a link: axe's target-size
        // rule counts the covered part of a target as missing.
        viewport: { width: 360, height: 1600 },
      });
    const a = await ctx(STATE.a);
    const b = await ctx(STATE.b);
    const headers = { origin: baseURL ?? '' };
    const created: string[] = [];
    try {
      const suffix = Math.random().toString(36).slice(2, 8);
      for (let i = 0; i < 5; i++) {
        const res = await a.request.post('/api/recipes', {
          headers,
          data: { content: recipe(`Prato ${suffix} ${String(i)}`, ['lunch', 'dinner'], ['rice']) },
        });
        expect(res.status()).toBe(201);
        created.push(((await res.json()) as { id: string }).id);
      }

      // A previous run may have left a week: reset it so the journey starts from a fresh proposal.
      const start = nextMonday();
      const existing = (await (await a.request.get(`/api/weeks/${start}`)).json()) as {
        week: { rev: number } | null;
      };
      if (existing.week) {
        const reset = await a.request.post(`/api/weeks/${start}/generate`, {
          headers,
          data: { rev: existing.week.rev },
        });
        expect(reset.status()).toBe(201);
      }

      const pa = await a.newPage();
      await pa.goto('/semana');
      await pa.getByRole('button', { name: w.nextWeek }).click();
      await expect(pa.getByRole('button', { name: w.nextWeek })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const generate = pa.getByRole('button', { name: w.generate });
      const approve = pa.getByRole('button', { name: w.approve });
      // The week loads first: either the empty state (generate) or the stored proposal.
      await expect(generate.or(approve)).toBeVisible();
      if (await generate.isVisible()) await generate.click();
      await expect(pa.getByText(w.proposal, { exact: true })).toBeVisible();
      await expect(approve).toBeVisible();
      await expectNoAxeViolations(pa);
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
      await expect(pb.getByText(w.lunch).first()).toBeVisible();

      // A approves: waiting for B.
      await pa.getByRole('button', { name: w.approve }).click();
      await expect(pa.getByText(new RegExp(`Falta ${other} aprovar`))).toBeVisible();
      await expect(pa.getByRole('button', { name: w.undoApprove })).toBeVisible();

      // B approves: the week is approved (B's screen polls; reload to avoid waiting 10 s).
      await pb.reload();
      await pb.getByRole('button', { name: w.nextWeek }).click();
      await pb.getByRole('button', { name: w.approve }).click();
      await expect(pb.getByText(w.approved)).toBeVisible();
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
