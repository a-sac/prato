import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Semana with bank ideas (spec 027d, 027f): a household with one main dish gets "Novo · Ideias de
// receitas" dishes as references. A generates and sees the badge and hint, opens the idea and goes
// back, B sees the same badge; A approves and sees the adopted line, the dish links to the recipe,
// /receitas lists it and B sees it after polling. 360px, axe light and dark, keyboard order.
// Works on this week so it never collides with semana.spec (next week). Synthetic data only.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const w = ptPT.screens.week;
const HINT = /das Ideias de receitas\. Ao aprovar, fic(a|am) nas receitas da casa\./;
const ADOPTED = /ficou nas receitas da casa\.|ficaram nas receitas da casa\./;

interface ApiWeek {
  rev: number;
  recipes: Record<string, { name: string; bankId?: string }>;
  meals: { recipeId?: string | null }[];
}

/** This Lisbon Monday as YYYY-MM-DD. */
function thisMonday(): string {
  const lisbon = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date());
  const d = new Date(`${lisbon}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const content = (name: string) => ({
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
});

test('Semana ideas: badge, hint, adoption on approve, both members; axe; keyboard', async ({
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
      viewport: { width: 360, height: 640 },
    });
  const a = await ctx(STATE.a);
  const b = await ctx(STATE.b);
  const headers = { origin: baseURL ?? '' };
  const start = thisMonday();
  const created: string[] = [];
  const getWeek = async (c: typeof a) =>
    ((await (await c.request.get(`/api/weeks/${start}`)).json()) as { week: ApiWeek | null }).week;
  // Fresh bank copies count against the week's cap of 2 (ADR-109), so copies left by earlier runs,
  // retries or other specs would leave this journey without ideas. Archive them before and after.
  const archiveBankCopies = async () => {
    const bank = (await (await a.request.get('/api/recipe-bank')).json()) as {
      items: { addedId: string | null }[];
    };
    for (const { addedId } of bank.items)
      if (addedId) await a.request.delete(`/api/recipes/${addedId}`, { headers });
  };
  try {
    await archiveBankCopies();
    const res = await a.request.post('/api/recipes', {
      headers,
      data: { content: content(`Prato ${Math.random().toString(36).slice(2, 8)}`) },
    });
    expect(res.status()).toBe(201);
    created.push(((await res.json()) as { id: string }).id);

    // A generates (through the API so a re-run on the same server starts from a fresh proposal).
    const stored = await getWeek(a);
    const gen = await a.request.post(`/api/weeks/${start}/generate`, {
      headers,
      data: { rev: stored?.rev ?? null },
    });
    expect(gen.status()).toBe(201);
    const proposal = ((await gen.json()) as { week: ApiWeek }).week;
    const ideas = Object.entries(proposal.recipes).filter(([, r]) => r.bankId !== undefined);
    expect(ideas.length).toBeGreaterThan(0);
    const ideaNames = ideas.map(([, r]) => r.name);

    const pa = await a.newPage();
    await pa.goto('/semana');
    await expect(pa.getByText(w.proposal, { exact: true })).toBeVisible();
    const badge = pa.getByText(w.badges.newIdea).first();
    await expect(badge).toBeVisible();
    await expect(pa.getByText(HINT)).toBeVisible();
    const ideaLink = pa.locator('a[href^="/receitas/ideias/"]').first();
    await expect(ideaLink).toBeVisible();
    expect((await ideaLink.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Keyboard order: the idea link comes before "Aprovar semana" in the tab sequence.
    await pa.locator('h1').focus();
    const approve = pa.getByRole('button', { name: w.approve });
    const order: string[] = [];
    for (let i = 0; i < 80 && !order.includes('approve'); i++) {
      await pa.keyboard.press('Tab');
      if (await ideaLink.evaluate((el) => el === document.activeElement)) order.push('idea');
      if (await approve.evaluate((el) => el === document.activeElement)) order.push('approve');
    }
    expect(order[0]).toBe('idea');
    expect(order).toContain('approve');

    // Axe at 360px in both themes, with the fixed bars out of the flow (axe does not scroll).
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
    expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    // Open the idea and come back.
    await ideaLink.click();
    await expect(pa).toHaveURL(/\/receitas\/ideias\/[a-z0-9-]+$/);
    await pa.goBack();
    await expect(pa).toHaveURL(/\/semana$/);
    await expect(pa.getByText(w.badges.newIdea).first()).toBeVisible();

    // B sees the same badge and hint.
    const pb = await b.newPage();
    await pb.goto('/semana');
    await expect(pb.getByText(w.badges.newIdea).first()).toBeVisible();
    await expect(pb.getByText(HINT)).toBeVisible();

    // A approves: the adopted line, the dish now links to its recipe.
    await approve.click();
    await expect(pa.getByText(ADOPTED)).toBeVisible();
    await expect(pa.getByText(w.badges.newIdea)).toHaveCount(0);
    await expect(pa.locator('a[href^="/receitas/ideias/"]')).toHaveCount(0);
    const adopted = await getWeek(a);
    expect(adopted).not.toBeNull();
    const copies = Object.entries(adopted?.recipes ?? {}).filter(
      ([id, r]) => ideaNames.includes(r.name) && !id.startsWith('bank:'),
    );
    expect(copies.length).toBeGreaterThan(0);
    for (const [id] of copies) created.push(id);
    const [copyId, copy] = copies[0] ?? ['', { name: '' }];
    await expect(pa.getByRole('link', { name: copy.name, exact: true }).first()).toHaveAttribute(
      'href',
      `/receitas/${copyId}`,
    );

    // /receitas lists the dish.
    await pa.goto('/receitas');
    await expect(
      pa
        .getByRole('list', { name: ptPT.screens.recipes.listLabel })
        .getByRole('link', { name: new RegExp(copy.name) })
        .first(),
    ).toBeVisible();

    // B sees the adopted dish after polling.
    await expect
      .poll(async () => {
        const wb = await getWeek(b);
        return Object.keys(wb?.recipes ?? {}).some((id) => id.startsWith('bank:'));
      })
      .toBe(false);
    await pb.goto('/receitas');
    await expect(
      pb
        .getByRole('list', { name: ptPT.screens.recipes.listLabel })
        .getByRole('link', { name: new RegExp(copy.name) })
        .first(),
    ).toBeVisible();
  } finally {
    // Leave the shared list as it was (routes.spec's /receitas axe runs on it).
    for (const id of created) await a.request.delete(`/api/recipes/${id}`, { headers });
    await archiveBankCopies();
    await a.close();
    await b.close();
  }
});
