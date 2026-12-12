import type { Locator, Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Receitas da casa (spec 026b): list and detail, read-only, household-shared. A seeds recipes over
// the API; B (same household) sees and opens them. Synthetic data only.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const r = ptPT.screens.recipes;

// Tab until each target holds focus, in the given order. A target reached out of order never
// matches within the budget, so this proves the keyboard order follows the visual order.
async function expectTabOrder(page: Page, targets: Locator[], budget = 40) {
  for (const target of targets) {
    let reached = false;
    for (let i = 0; i < budget && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await target.evaluate((el) => el === document.activeElement);
    }
    expect(reached, `Tab reaches ${String(target)} in order`).toBe(true);
  }
}

function recipe(name: string, over: Record<string, unknown> = {}) {
  return {
    v: 1,
    name,
    servings: 2,
    meals: ['lunch', 'dinner'],
    totalMinutes: 90,
    activeMinutes: 20,
    effort: 'medium',
    equipment: ['oven'],
    protein: 'none',
    tags: ['rice'],
    ingredients: [
      { key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' },
      {
        key: 'molho',
        name: 'Molho sintético',
        qty: 1.5,
        unit: 'unit',
        gramsEach: 50,
        contains: ['soy'],
      },
      { key: 'sal', name: 'Sal sintético', qty: null, unit: 'g', contains: [] },
    ],
    steps: ['Passo principal sintético.'],
    ...over,
  };
}

test.describe('household recipes', () => {
  test('A: list, search, detail, Bimby switch; B sees it; not found; axe', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const suffix = Math.random().toString(36).slice(2, 8);
    const feijoada = `Feijoada ${suffix}`;
    const other = `Sopa ${suffix}`;
    const ctx = async (state: string) =>
      browser.newContext({
        storageState: state,
        ...(baseURL ? { baseURL } : {}),
        ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        viewport: { width: 360, height: 640 },
      });
    const a = await ctx(STATE.a);
    const b = await ctx(STATE.b);
    try {
      const pa = await a.newPage();
      const errors: string[] = [];
      pa.on('console', (m) => {
        if (m.type() === 'error' && !m.text().includes('status of 404')) errors.push(m.text());
      });
      const bimby = { steps: ['Passo Bimby sintético.'], totalMinutes: 45, activeMinutes: 10 };
      const headers = { origin: baseURL ?? '' };
      const created = await a.request.post('/api/recipes', {
        headers,
        data: { content: recipe(feijoada, { bimby, equipment: ['oven', 'bimby'] }) },
      });
      expect(created.status()).toBe(201);
      const { id } = (await created.json()) as { id: string };
      expect(
        (
          await a.request.post('/api/recipes', { headers, data: { content: recipe(other) } })
        ).status(),
      ).toBe(201);

      // Eu → Receitas da casa
      await pa.goto('/eu');
      await pa.getByRole('main').getByRole('link', { name: r.row, exact: true }).click();
      await expect(pa).toHaveURL(/\/receitas$/);
      await expect(pa.locator('h1')).toHaveText(r.title);
      await expect(pa.locator('h1')).toBeFocused();
      const nav = pa.getByRole('navigation', { name: ptPT.nav.label });
      await expect(nav.locator('[aria-current]')).toHaveCount(0);

      // Search, accentless
      await pa.getByLabel(r.search).fill(`feijoada ${suffix}`);
      const list = pa.getByRole('list', { name: r.listLabel });
      await expect(list.getByRole('listitem')).toHaveCount(1);
      await expect(
        pa.getByRole('status').filter({ hasText: '1 receita encontrada' }),
      ).toBeVisible();
      await expectNoAxeViolations(pa);
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );

      // Detail
      await list.getByRole('link', { name: new RegExp(feijoada) }).click();
      await expect(pa).toHaveURL(new RegExp(`/receitas/${id}$`));
      await expect(pa.locator('h1')).toHaveText(feijoada);
      await expect(pa.locator('h1')).toBeFocused();
      const api = (await (await a.request.get(`/api/recipes/${id}`)).json()) as {
        recipe: { derived: { contains: string[] } };
      };
      expect(api.recipe.derived.contains).toContain('soy');
      await expect(pa.getByText(/^Contém: .*soja/)).toBeVisible();
      await expect(pa.getByText('1,5 un.')).toBeVisible();
      await expect(pa.getByText('q.b.')).toBeVisible();
      await expectNoAxeViolations(pa);

      // Bimby switch, keyboard, remembered across a reload
      const sw = pa.getByRole('switch', { name: r.steps.bimby });
      await sw.focus();
      await pa.keyboard.press('Space');
      await expect(pa.getByText('Passo Bimby sintético.')).toBeVisible();
      await pa.reload();
      await expect(pa.getByRole('switch', { name: r.steps.bimby })).toBeChecked();
      await expect(pa.getByText('Passo Bimby sintético.')).toBeVisible();
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );

      // Semana → Receitas
      await pa.goto('/semana');
      await pa.getByRole('link', { name: r.weekLink, exact: true }).click();
      await expect(pa).toHaveURL(/\/receitas$/);

      // B, same household
      const pb = await b.newPage();
      await pb.goto('/receitas');
      await pb
        .getByRole('list', { name: r.listLabel })
        .getByRole('link', { name: new RegExp(feijoada) })
        .click();
      await expect(pb.locator('h1')).toHaveText(feijoada);

      // Unknown id
      await pb.goto('/receitas');
      await pb.evaluate(() => {
        window.history.pushState({}, '', '/receitas/00000000-0000-4000-8000-000000000000');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await expect(pb.locator('h1')).toHaveText(r.notFound.title);
      await expect(pb.locator('h1')).toBeFocused();
      await expect(pb.getByRole('link', { name: r.notFound.link })).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await a.close();
      await b.close();
    }
  });
});

test.describe('add a recipe (026c)', () => {
  test('A adds one with a linked and an unlinked ingredient; B sees it; axe; keyboard', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const e = r.editor;
    const suffix = Math.random().toString(36).slice(2, 8);
    const name = `Arroz de teste ${suffix}`;
    const ctx = async (state: string) =>
      browser.newContext({
        storageState: state,
        ...(baseURL ? { baseURL } : {}),
        ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        viewport: { width: 360, height: 640 },
      });
    const a = await ctx(STATE.a);
    const b = await ctx(STATE.b);
    try {
      const pa = await a.newPage();
      await pa.goto('/receitas');
      await pa.getByRole('link', { name: r.add }).first().waitFor();
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });

      // Keyboard order on the list: search, rows, "Adicionar receita", nav
      await pa.locator('h1').focus();
      await expectTabOrder(pa, [
        pa.getByLabel(r.search),
        pa.getByRole('list', { name: r.listLabel }).getByRole('link').first(),
        pa.getByRole('link', { name: r.add }).first(),
        pa.getByRole('navigation', { name: ptPT.nav.label }).getByRole('link').first(),
      ]);

      await pa.getByRole('link', { name: r.add }).first().click();
      await expect(pa).toHaveURL(/\/receitas\/nova$/);
      await expect(pa.locator('h1')).toHaveText(e.title);
      await expect(pa.locator('h1')).toBeFocused();

      // Keyboard order follows the visual order
      await expectTabOrder(
        pa,
        [
          pa.getByLabel(e.name, { exact: true }).first(),
          pa.getByLabel(e.servings),
          pa.getByRole('checkbox', { name: ptPT.recipeTags.breakfast, exact: true }),
          pa.getByRole('checkbox', { name: e.lunch, exact: true }),
          pa.getByRole('checkbox', { name: ptPT.recipeTags.snack, exact: true }),
          pa.getByRole('checkbox', { name: e.dinner, exact: true }),
          pa.getByLabel(e.totalMinutes),
          pa.getByLabel(e.activeMinutes),
          pa.getByRole('radio', { name: r.efforts.easy }),
          pa.getByLabel(e.protein),
          pa.getByRole('checkbox', { name: ptPT.equipment.oven, exact: true }),
          pa.getByRole('checkbox', { name: ptPT.recipeTags.packable, exact: true }),
          pa.getByRole('group', { name: 'Ingrediente 1' }).getByLabel(e.ingredients.name),
          pa.getByRole('button', { name: e.save }),
        ],
        20,
      );

      // Keyboard-only add and remove of a row
      await pa.getByRole('button', { name: e.ingredients.add }).focus();
      await pa.keyboard.press('Enter');
      await expect(
        pa.getByRole('group', { name: 'Ingrediente 2' }).getByLabel(e.ingredients.name),
      ).toBeFocused();
      await pa
        .getByRole('group', { name: 'Ingrediente 2' })
        .getByRole('button', { name: e.ingredients.remove })
        .focus();
      await pa.keyboard.press('Enter');
      await expect(pa.getByRole('button', { name: e.ingredients.add })).toBeFocused();
      await pa.getByRole('button', { name: e.ingredients.add }).click();

      await pa.getByLabel(e.name, { exact: true }).first().fill(name);
      await pa.getByLabel(e.servings).fill('2');
      await pa.getByLabel(e.totalMinutes).fill('40');
      await pa.getByLabel(e.activeMinutes).fill('15');
      await pa.getByRole('radio', { name: r.efforts.easy }).check();
      await pa.getByLabel(e.protein).selectOption('none');
      const row1 = pa.getByRole('group', { name: 'Ingrediente 1' });
      await row1.getByLabel(e.ingredients.name).fill('Arroz cozido');
      await row1.getByLabel(e.ingredients.qty).fill('200');
      const row2 = pa.getByRole('group', { name: 'Ingrediente 2' });
      await row2.getByLabel(e.ingredients.name).fill(`Molho sintético ${suffix}`);
      await row2.getByLabel(e.ingredients.qty).fill('1,5');
      await pa.getByLabel('Passo 1', { exact: true }).fill('Cozer.');

      await pa.getByRole('button', { name: e.save }).click();
      await expect(row2.getByText(e.issues.missingContains)).toBeVisible();
      await expect(row2.getByRole('radio').first()).toBeFocused();
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );

      await row2.getByRole('radio', { name: e.ingredients.some, exact: true }).check();
      await row2.getByRole('checkbox', { name: 'soja' }).check();
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa).toHaveURL(/\/receitas\/[0-9a-f-]{36}$/);
      await expect(pa.locator('h1')).toHaveText(name);
      await expect(pa.locator('h1')).toBeFocused();
      await expect(pa.getByText(e.saved)).toBeVisible();
      await expect(pa.getByText(/^Contém: .*soja/)).toBeVisible();

      // The same name again
      await pa.goto('/receitas/nova');
      await pa.getByLabel(e.name, { exact: true }).first().fill(name);
      await pa.getByLabel(e.servings).fill('2');
      await pa.getByLabel(e.totalMinutes).fill('40');
      await pa.getByLabel(e.activeMinutes).fill('15');
      await pa.getByRole('radio', { name: r.efforts.easy }).check();
      await pa.getByLabel(e.protein).selectOption('none');
      const again = pa.getByRole('group', { name: 'Ingrediente 1' });
      await again.getByLabel(e.ingredients.name).fill('Arroz cozido');
      await again.getByLabel(e.ingredients.qty).fill('200');
      await pa.getByLabel('Passo 1', { exact: true }).fill('Cozer.');
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa.getByText(e.errors.nameTaken)).toBeVisible();
      await expect(pa.getByLabel(e.name, { exact: true }).first()).toBeFocused();

      // B, same household
      const pb = await b.newPage();
      await pb.goto('/receitas');
      await expect(
        pb.getByRole('list', { name: r.listLabel }).getByRole('link', { name: new RegExp(name) }),
      ).toBeVisible();
    } finally {
      await a.close();
      await b.close();
    }
  });
});

test.describe('edit a recipe (026e)', () => {
  test('A edits and keeps carried fields; stale save from two contexts; archived while open', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const e = r.editor;
    const suffix = Math.random().toString(36).slice(2, 8);
    const name = `Arroz editável ${suffix}`;
    const ctx = async (state: string) =>
      browser.newContext({
        storageState: state,
        ...(baseURL ? { baseURL } : {}),
        ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        viewport: { width: 360, height: 640 },
      });
    const a = await ctx(STATE.a);
    const b = await ctx(STATE.b);
    try {
      const headers = { origin: baseURL ?? '' };
      const bimby = { steps: ['Passo Bimby sintético.'], totalMinutes: 45, activeMinutes: 10 };
      const source = { label: 'Caderno sintético' };
      const seeded = recipe(name, {
        bimby,
        source,
        notes: 'Nota sintética.',
        equipment: ['oven', 'bimby'],
      });
      const created = await a.request.post('/api/recipes', {
        headers,
        data: { content: seeded },
      });
      expect(created.status()).toBe(201);
      const { id } = (await created.json()) as { id: string };

      const pa = await a.newPage();
      await pa.goto(`/receitas/${id}`);
      await expect(pa.locator('h1')).toHaveText(name);

      // Keyboard: from the h1 the first control is "Editar receita"
      await pa.locator('h1').focus();
      await expectTabOrder(pa, [pa.getByRole('link', { name: r.edit })], 3);
      await pa.keyboard.press('Enter');
      await expect(pa).toHaveURL(new RegExp(`/receitas/${id}/editar$`));
      await expect(pa.locator('h1')).toHaveText(e.editTitle);
      await expect(pa.locator('h1')).toBeFocused();
      await expect(pa.getByLabel(e.servings)).toHaveValue('2');
      // The linked row shows the catalog line (026h: the index knows its food) and no allergen radios
      const linked = pa.getByRole('group', { name: 'Ingrediente 1' });
      await expect(linked.getByText(e.ingredients.fromCatalogNone)).toBeVisible();
      await expect(linked.getByRole('radio')).toHaveCount(0);

      await pa.getByLabel(e.servings).fill('3');
      await pa.getByLabel('Passo 1', { exact: true }).fill('Passo editado sintético.');
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa).toHaveURL(new RegExp(`/receitas/${id}$`));
      await expect(pa.getByText('Para 3 pessoas')).toBeVisible();
      await expect(pa.getByText(e.saved)).toBeVisible();
      await expect(pa.locator('h1')).toBeFocused();

      const got = (await (await a.request.get(`/api/recipes/${id}`)).json()) as {
        recipe: { rev: number; content: Record<string, unknown> };
      };
      expect(got.recipe.content).toMatchObject({
        servings: 3,
        equipment: ['oven', 'bimby'],
        tags: ['rice'],
        bimby,
        notes: 'Nota sintética.',
        source,
      });
      const rows = got.recipe.content.ingredients as Record<string, unknown>[];
      expect(rows[1]).toMatchObject({ gramsEach: 50 });

      // Stale: A and B both open the edit screen; B saves first
      const pb = await b.newPage();
      await pa.goto(`/receitas/${id}/editar`);
      await pb.goto(`/receitas/${id}/editar`);
      await expect(pa.getByLabel(e.servings)).toHaveValue('3');
      await expect(pb.getByLabel(e.servings)).toHaveValue('3');
      await pb.getByLabel('Passo 1', { exact: true }).fill('Passo do B sintético.');
      await pb.getByRole('button', { name: e.save }).click();
      await expect(pb.getByText(e.saved)).toBeVisible();

      await pa.getByLabel(e.servings).fill('4');
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa.getByRole('alert').filter({ hasText: e.errors.stale })).toBeVisible();
      await expect(pa.getByLabel(e.servings)).toHaveValue('4');
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );

      await pa.getByRole('button', { name: e.reload }).click();
      await expect(pa.getByLabel('Passo 1', { exact: true })).toHaveValue('Passo do B sintético.');
      await expect(pa.getByRole('status').filter({ hasText: e.reloaded })).toBeVisible();
      await expect(pa.getByLabel(e.name, { exact: true }).first()).toBeFocused();
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa).toHaveURL(new RegExp(`/receitas/${id}$`));
      await expect(pa.getByText(e.saved)).toBeVisible();

      // Archived while B's edit screen is open
      await pb.goto(`/receitas/${id}/editar`);
      await expect(pb.getByLabel(e.servings)).toBeVisible();
      expect((await a.request.delete(`/api/recipes/${id}`, { headers })).status()).toBe(204);
      await pb.getByLabel(e.servings).fill('2');
      await pb.getByRole('button', { name: e.save }).click();
      await expect(pb.getByText(e.errors.archived)).toBeVisible();
      // 026d: put it back from the editor and save
      await pb.getByRole('button', { name: r.restore, exact: true }).click();
      await expect(pb.getByRole('status').filter({ hasText: e.restoredSave })).toBeVisible();
      await expect(pb.getByRole('button', { name: e.save })).toBeFocused();
      await pb.getByRole('button', { name: e.save }).click();
      await expect(pb.getByText(e.saved)).toBeVisible();
      expect((await a.request.delete(`/api/recipes/${id}`, { headers })).status()).toBe(204);
      await pb.goto(`/receitas/${id}/editar`);
      await expect(pb.getByText(r.archived)).toBeVisible();
      await expect(pb.getByRole('textbox')).toHaveCount(0);
    } finally {
      await a.close();
      await b.close();
    }
  });
});

test.describe('recipe details (026f)', () => {
  test('A sets breakfast, equipment, tag, notes, source and step order; the weight needs one step', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const e = r.editor;
    const suffix = Math.random().toString(36).slice(2, 8);
    const name = `Pequeno-almoço de teste ${suffix}`;
    const a = await browser.newContext({
      storageState: STATE.a,
      ...(baseURL ? { baseURL } : {}),
      ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
      viewport: { width: 360, height: 640 },
    });
    try {
      const pa = await a.newPage();
      await pa.goto('/receitas/nova');
      await pa.getByLabel(e.name, { exact: true }).first().fill(name);
      await pa.getByLabel(e.servings).fill('2');
      await pa.getByRole('checkbox', { name: e.lunch, exact: true }).uncheck();
      await pa.getByRole('checkbox', { name: e.dinner, exact: true }).uncheck();
      await pa.getByRole('checkbox', { name: ptPT.recipeTags.breakfast, exact: true }).check();
      await pa.getByLabel(e.totalMinutes).fill('20');
      await pa.getByLabel(e.activeMinutes).fill('10');
      await pa.getByRole('radio', { name: r.efforts.easy }).check();
      await pa.getByLabel(e.protein).selectOption('none');
      await pa.getByRole('checkbox', { name: ptPT.equipment.oven, exact: true }).check();
      await pa.getByRole('checkbox', { name: ptPT.recipeTags.packable, exact: true }).check();
      const row = pa.getByRole('group', { name: 'Ingrediente 1' });
      await row.getByLabel(e.ingredients.name).fill('Arroz cozido');
      await row.getByLabel(e.ingredients.qty).fill('200');
      await pa.getByLabel('Passo 1', { exact: true }).fill('Primeiro.');
      await pa.getByRole('button', { name: e.steps.add }).click();
      await pa.getByLabel('Passo 2', { exact: true }).fill('Segundo.');
      await pa.getByRole('button', { name: e.steps.add }).click();
      await pa.getByLabel('Passo 3', { exact: true }).fill('Terceiro.');
      await pa.getByLabel(e.notes).fill('Nota sintética.');
      await pa
        .getByRole('group', { name: e.source.title })
        .getByLabel(e.source.label)
        .fill('Caderno sintético');
      await pa.getByLabel(e.source.url).fill('http://exemplo.invalid/receita');

      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa.getByLabel(e.source.url)).toBeFocused();
      await expect(pa.getByText(e.issues.badUrl)).toBeVisible();
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );
      // Tap targets (>= 44 px)
      const height = async (loc: Locator) => (await loc.boundingBox())?.height ?? 0;
      expect(
        // The chip's tap target is its <label>; the visually hidden input sits inside the 1 px border.
        await height(
          pa.locator('label', {
            has: pa.getByRole('checkbox', { name: ptPT.equipment.oven, exact: true }),
          }),
        ),
      ).toBeGreaterThanOrEqual(44);
      expect(
        await height(pa.getByRole('button', { name: 'Subir passo 3' })),
      ).toBeGreaterThanOrEqual(44);
      expect(
        await height(pa.getByRole('button', { name: 'Descer passo 1' })),
      ).toBeGreaterThanOrEqual(44);
      await pa.getByLabel(e.source.url).fill('https://exemplo.invalid/receita');

      // Keyboard: "Subir passo 3" moves the step up and keeps the focus on it
      const up = pa.getByRole('button', { name: 'Subir passo 3' });
      await up.focus();
      await pa.keyboard.press('Enter');
      await expect(pa.getByRole('button', { name: 'Subir passo 2' })).toBeFocused();
      await expect(
        pa.getByRole('status').filter({ hasText: 'Passo movido para a posição 2.' }),
      ).toBeAttached();
      await expect(pa.getByLabel('Passo 2', { exact: true })).toHaveValue('Terceiro.');

      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa).toHaveURL(/\/receitas\/[0-9a-f-]{36}$/);
      await expect(pa.getByText('Nota sintética.')).toBeVisible();
      await expect(pa.getByRole('link', { name: 'Caderno sintético' })).toBeVisible();
      const id = pa.url().split('/').pop() ?? '';
      const got = (await (await a.request.get(`/api/recipes/${id}`)).json()) as {
        recipe: { content: Record<string, unknown> };
      };
      expect(got.recipe.content).toMatchObject({
        meals: [],
        equipment: ['oven'],
        tags: ['packable', 'breakfast'],
        steps: ['Primeiro.', 'Terceiro.', 'Segundo.'],
      });

      // Edit: chips are prefilled; a linked row switched to "un." needs a weight
      await pa.goto(`/receitas/${id}/editar`);
      await expect(
        pa.getByRole('checkbox', { name: ptPT.equipment.oven, exact: true }),
      ).toBeChecked();
      await expect(
        pa.getByRole('checkbox', { name: ptPT.recipeTags.packable, exact: true }),
      ).toBeChecked();
      await expect(
        pa.getByRole('checkbox', { name: ptPT.recipeTags.breakfast, exact: true }),
      ).toBeChecked();
      const linked = pa.getByRole('group', { name: 'Ingrediente 1' });
      await linked.getByLabel(e.ingredients.unit).selectOption('unit');
      await linked.getByLabel(e.ingredients.qty).fill('2');
      await pa.getByRole('button', { name: e.save }).click();
      const weight = linked.getByLabel(e.ingredients.gramsEach);
      await expect(weight).toBeFocused();
      await expect(linked.getByText(e.issues.notConvertibleEach)).toBeVisible();
      await pa.emulateMedia({ colorScheme: 'dark' });
      expect(
        await pa.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
      await pa.emulateMedia({ colorScheme: 'light' });
      await weight.fill('120');
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa).toHaveURL(new RegExp(`/receitas/${id}$`));
      const after = (await (await a.request.get(`/api/recipes/${id}`)).json()) as {
        recipe: { content: { ingredients: Record<string, unknown>[] } };
      };
      expect(after.recipe.content.ingredients[0]).toMatchObject({ unit: 'unit', gramsEach: 120 });
    } finally {
      await a.close();
    }
  });
});

test.describe('recipe Bimby version (026g)', () => {
  test('A adds, reorders and removes a Bimby version; the detail switch shows it', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const e = r.editor;
    const suffix = Math.random().toString(36).slice(2, 8);
    const name = `Sopa Bimby de teste ${suffix}`;
    const a = await browser.newContext({
      storageState: STATE.a,
      ...(baseURL ? { baseURL } : {}),
      ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
      viewport: { width: 360, height: 640 },
    });
    try {
      const pa = await a.newPage();
      await pa.goto('/receitas/nova');
      await pa.getByLabel(e.name, { exact: true }).first().fill(name);
      await pa.getByLabel(e.servings).fill('2');
      await pa.getByLabel(e.totalMinutes, { exact: true }).fill('30');
      await pa.getByLabel(e.activeMinutes, { exact: true }).fill('10');
      await pa.getByRole('radio', { name: r.efforts.easy }).check();
      await pa.getByLabel(e.protein).selectOption('none');
      const row = pa.getByRole('group', { name: 'Ingrediente 1' });
      await row.getByLabel(e.ingredients.name).fill('Arroz cozido');
      await row.getByLabel(e.ingredients.qty).fill('200');
      await pa.getByLabel('Passo 1', { exact: true }).fill('Servir.');

      const sw = pa.getByRole('switch', { name: e.bimby.switch });
      await sw.focus();
      await pa.keyboard.press('Space');
      await expect(sw).toBeChecked();
      await pa.getByRole('button', { name: e.bimby.add }).click();
      await pa.getByLabel('Passo Bimby 1', { exact: true }).fill('Picar.');
      await pa.getByLabel('Passo Bimby 2', { exact: true }).fill('Cozer.');

      // Blank times: errors on the Bimby fields, the first one focused
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa.getByLabel(e.bimby.totalMinutes)).toBeFocused();
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );
      await pa.getByLabel(e.bimby.totalMinutes).fill('25');
      await pa.getByLabel(e.bimby.activeMinutes).fill('5');

      await pa.getByRole('button', { name: 'Subir passo Bimby 2' }).focus();
      await pa.keyboard.press('Enter');
      await expect(pa.getByRole('button', { name: 'Descer passo Bimby 1' })).toBeFocused();
      await expect(pa.getByLabel('Passo Bimby 1', { exact: true })).toHaveValue('Cozer.');

      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa).toHaveURL(/\/receitas\/[0-9a-f-]{36}$/);
      const id = pa.url().split('/').pop() ?? '';
      const read = async () =>
        (await (await a.request.get(`/api/recipes/${id}`)).json()) as {
          recipe: { content: { bimby?: unknown } };
        };
      expect((await read()).recipe.content.bimby).toEqual({
        steps: ['Cozer.', 'Picar.'],
        totalMinutes: 25,
        activeMinutes: 5,
      });
      await pa.getByRole('switch', { name: r.steps.bimby }).check();
      await expect(pa.getByText('Cozer.')).toBeVisible();

      // Edit: prefilled, switched off, saved: the variant is gone
      await pa.goto(`/receitas/${id}/editar`);
      const edit = pa.getByRole('switch', { name: e.bimby.switch });
      await expect(edit).toBeChecked();
      await expect(pa.getByLabel('Passo Bimby 1', { exact: true })).toHaveValue('Cozer.');
      await edit.uncheck();
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa).toHaveURL(new RegExp(`/receitas/${id}$`));
      expect((await read()).recipe.content.bimby).toBeUndefined();
      await expect(pa.getByRole('switch', { name: r.steps.bimby })).toHaveCount(0);
    } finally {
      await a.close();
    }
  });
});

test.describe('remove and restore (026d)', () => {
  test('A removes and undoes; B restores from the notice; a name clash is explained', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const suffix = Math.random().toString(36).slice(2, 8);
    const name = `Arroz removível ${suffix}`;
    const ctx = async (state: string) =>
      browser.newContext({
        storageState: state,
        ...(baseURL ? { baseURL } : {}),
        ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        viewport: { width: 360, height: 640 },
      });
    const a = await ctx(STATE.a);
    const b = await ctx(STATE.b);
    try {
      const headers = { origin: baseURL ?? '' };
      const created = await a.request.post('/api/recipes', {
        headers,
        data: { content: recipe(name) },
      });
      expect(created.status()).toBe(201);
      const { id } = (await created.json()) as { id: string };

      const pa = await a.newPage();
      await pa.goto(`/receitas/${id}`);
      const main = pa.locator('main');
      const removeBtn = main.getByRole('button', { name: r.remove, exact: true });
      await removeBtn.focus();
      await pa.keyboard.press('Enter');
      await expect(main.getByText(r.removed, { exact: true })).toBeVisible();
      const undo = main.getByRole('button', { name: r.undo, exact: true });
      await expect(undo).toBeFocused();
      expect((await undo.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa);
      await pa.emulateMedia({ colorScheme: 'light' });

      await pa.keyboard.press('Space');
      await expect(main.getByText(r.restored, { exact: true })).toBeVisible();
      await expect(main.getByRole('link', { name: r.edit })).toBeFocused();

      // Removed: gone from the list; B opens the URL and restores it
      await removeBtn.click();
      await expect(undo).toBeVisible();
      await pa.goto('/receitas');
      await expect(pa.getByText(name)).toHaveCount(0);

      const pb = await b.newPage();
      await pb.goto(`/receitas/${id}`);
      await expect(pb.getByText(r.archived)).toBeVisible();
      await pb.getByRole('button', { name: r.restore, exact: true }).click();
      await expect(pb.getByText(r.restored, { exact: true })).toBeVisible();
      await pa.reload();
      await expect(pa.getByText(name).first()).toBeVisible();

      // Name clash: remove, seed another with the same name, restore
      await pb.getByRole('button', { name: r.remove, exact: true }).click();
      await expect(pb.getByRole('button', { name: r.undo, exact: true })).toBeVisible();
      const clash = await a.request.post('/api/recipes', {
        headers,
        data: { content: recipe(name) },
      });
      expect(clash.status()).toBe(201);
      await pb.getByRole('button', { name: r.undo, exact: true }).click();
      await expect(pb.getByRole('alert').filter({ hasText: r.restoreNameTaken })).toBeVisible();
      await expect(pb.getByRole('button', { name: r.undo, exact: true })).toBeFocused();
    } finally {
      await a.close();
      await b.close();
    }
  });
});

test.describe('food autocomplete (026h)', () => {
  test('A picks catalog foods by keyboard; the catalog line replaces the allergen choice; saved; axe; no CSP violation', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    const e = r.editor;
    const name = `Massa de teste ${Math.random().toString(36).slice(2, 8)}`;
    const a = await browser.newContext({
      storageState: STATE.a,
      ...(baseURL ? { baseURL } : {}),
      ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
      viewport: { width: 360, height: 640 },
    });
    try {
      await a.addInitScript(() => {
        const w = window as unknown as { __csp: string[] };
        w.__csp = [];
        document.addEventListener('securitypolicyviolation', (ev) => {
          w.__csp.push(`${ev.violatedDirective} ${ev.blockedURI}`);
        });
      });
      const pa = await a.newPage();
      await pa.goto('/receitas/nova');
      const row1 = pa.getByRole('group', { name: 'Ingrediente 1' });
      const box = row1.getByRole('combobox', { name: e.ingredients.name });
      await box.click();
      await pa.keyboard.type('arroz c');
      const list = pa.getByRole('listbox', { name: new RegExp(e.ingredients.suggestions) });
      await expect(list).toBeVisible();
      for (const option of await list.getByRole('option').all()) {
        expect((await option.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      // While open, React Aria's combobox aria-hides the rest of the page (focus stays in the
      // input, and the menu closes on blur), so axe checks the field and the listbox; the whole
      // page is checked once the menu is closed.
      const openParts = ['[role="combobox"][aria-expanded="true"]', '[role="listbox"]'];
      await expectNoAxeViolations(pa, openParts);
      await pa.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(pa, openParts);
      await pa.emulateMedia({ colorScheme: 'light' });
      await pa.keyboard.press('Escape');
      await expect(list).toBeHidden();
      await expect(box).toHaveValue('arroz c');
      await expectNoAxeViolations(pa);

      await box.fill('');
      await pa.keyboard.type('arroz cr');
      await pa.keyboard.press('ArrowDown');
      await pa.keyboard.press('Enter');
      await expect(box).toHaveValue('Arroz cru');
      await expect(row1.getByText(e.ingredients.fromCatalogNone)).toBeVisible();

      await pa.getByRole('button', { name: e.ingredients.add }).click();
      const row2 = pa.getByRole('group', { name: 'Ingrediente 2' });
      await row2.getByRole('combobox', { name: e.ingredients.name }).fill('Massa crua');
      await expect(row2.getByText(/^Do catálogo · contém: .*glúten/)).toBeVisible();

      await pa.getByLabel(e.name, { exact: true }).first().fill(name);
      await pa.getByLabel(e.servings).fill('2');
      await pa.getByLabel(e.totalMinutes).fill('40');
      await pa.getByLabel(e.activeMinutes).fill('15');
      await pa.getByRole('radio', { name: r.efforts.easy }).check();
      await pa.getByLabel(e.protein).selectOption('none');
      await row1.getByLabel(e.ingredients.qty).fill('200');
      await row2.getByLabel(e.ingredients.qty).fill('100');
      await pa.getByLabel('Passo 1', { exact: true }).fill('Cozer.');
      expect(await pa.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      );
      await pa.getByRole('button', { name: e.save }).click();
      await expect(pa).toHaveURL(/\/receitas\/[0-9a-f-]{36}$/);
      await expect(pa.getByText(/^Contém: .*glúten/)).toBeVisible();
      expect(await pa.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
      // Leave the shared list as it was (routes.spec's /receitas axe runs at 360 x 640)
      const id = new URL(pa.url()).pathname.split('/').pop() ?? '';
      const headers = { origin: baseURL ?? '' };
      expect((await a.request.delete(`/api/recipes/${id}`, { headers })).status()).toBe(204);
    } finally {
      await a.close();
    }
  });
});
