import { ptPT } from '../src/i18n/pt-PT.ts';
import type { APIRequestContext } from '@playwright/test';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { USER_F } from './users.ts';

// Lojas → "Orçamento e loja principal" (spec 064d). Household-shared: B sees what A saved.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const s = ptPT.screens.shopping.stores;

test.describe('Orçamento e loja principal', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A sets a budget and a main store, B sees them, A removes the budget', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const STORE = `Loja Orçamento ${testInfo.project.name.replaceAll('-', ' ')} ${String(testInfo.repeatEachIndex)} ${String(testInfo.retry)}`;
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    const a = await ctxA.newPage();
    try {
      await a.goto('/compras/lojas');
      await a.getByLabel(s.name).fill(STORE);
      await a.getByRole('button', { name: s.add }).click();
      await expect(a.getByRole('heading', { name: STORE })).toBeVisible();

      await a.getByLabel(s.settings.budget, { exact: true }).fill('20');
      await a.getByRole('button', { name: s.settings.saveBudget }).click();
      await expect(a.getByText(s.settings.budgetSaved)).toBeVisible();
      await a.getByLabel(s.settings.mainStore, { exact: true }).selectOption({ label: STORE });
      await expect(a.getByText(s.settings.mainStoreSaved)).toBeVisible();

      await a.getByLabel(s.settings.budget, { exact: true }).fill('5');
      await a.getByRole('button', { name: s.settings.saveBudget }).click();
      await expect(a.getByText(s.settings.badBudget)).toBeVisible();
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });

      const b = await ctxB.newPage();
      await b.goto('/compras/lojas');
      await expect(b.getByLabel(s.settings.budget, { exact: true })).toHaveValue('20');
      await expect(b.getByLabel(s.settings.mainStore, { exact: true })).toContainText(STORE);

      await a.reload();
      await a.getByRole('button', { name: s.settings.removeBudget }).click();
      await expect(a.getByText(s.settings.budgetRemoved)).toBeVisible();
      await a
        .getByLabel(s.settings.mainStore, { exact: true })
        .selectOption({ label: s.settings.none });
      await expect(a.getByText(s.settings.mainStoreSaved)).toBeVisible();
    } finally {
      // The store is household-shared and the run's DB is long-lived: archive it.
      const list = await a.request.get('/api/stores').catch(() => null);
      const { stores = [] } = list?.ok()
        ? ((await list.json()) as { stores?: { id: string; name: string }[] })
        : {};
      for (const st of stores.filter((x) => x.name === STORE)) {
        await a.request.delete(`/api/stores/${st.id}`, { headers: { origin: baseURL ?? '' } });
      }
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('budget and main store reach the Compras bar for A and B; another household sees nothing', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const tag = `${testInfo.project.name.replaceAll('-', ' ')} ${String(testInfo.repeatEachIndex)} ${String(testInfo.retry)}`;
    const UM = `Loja Barra Um ${tag}`;
    const DOIS = `Loja Barra Dois ${tag}`;
    const headers = { origin: baseURL ?? '' };
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    const ctxF = await browser.newContext(baseURL ? { baseURL } : {});
    const storeIds: string[] = [];
    const itemIds: string[] = [];
    const post = async (req: APIRequestContext, url: string, data: unknown) => {
      const res = await req.post(url, { headers, data });
      expect(res.ok(), `${url} ${String(res.status())}`).toBe(true);
      return (await res.json()) as Record<string, unknown>;
    };
    const a = await ctxA.newPage();
    try {
      // Synthetic data through the API; the UI journey below is the unit under test.
      const mk = async (name: string) => {
        const body = (await post(a.request, '/api/stores', { name })) as { store: { id: string } };
        storeIds.push(body.store.id);
        return body.store.id;
      };
      const um = await mk(UM);
      const dois = await mk(DOIS);
      for (const [store, key, priceCents] of [
        [um, 'food:arroz-cru', 1500],
        [um, 'food:leite-meio-gordo', 1400],
        [dois, 'food:arroz-cru', 1200],
      ] as const) {
        await post(a.request, '/api/prices', { storeId: store, key, packSize: 1000, priceCents });
      }
      for (const key of ['food:arroz-cru', 'food:leite-meio-gordo']) {
        const id = crypto.randomUUID();
        itemIds.push(id);
        await post(a.request, '/api/shopping/ops', {
          ops: [{ op: 'add', id, key, at: Date.now() }],
        });
      }
      // The household list is shared with the rest of the suite: lines other specs left behind
      // would push Loja Barra Um under the comparison coverage and hide the budget sentence. Price them
      // in Loja Barra Um too (loose, cheap); the store and its prices are archived in `finally`.
      const listRes = await a.request.get('/api/shopping');
      expect(listRes.ok()).toBe(true);
      const { items } = (await listRes.json()) as { items: { key: string }[] };
      const others = new Set(items.map((i) => i.key));
      others.delete('food:arroz-cru');
      others.delete('food:leite-meio-gordo');
      for (const key of others) {
        await a.request
          .post('/api/prices', {
            headers,
            data: { storeId: um, key, loose: true, priceCents: 100 },
          })
          .catch(() => undefined);
      }

      // Settings by keyboard.
      await a.goto('/compras/lojas');
      await a.getByLabel(s.settings.budget, { exact: true }).focus();
      await a.keyboard.type('20');
      await a.keyboard.press('Enter');
      await expect(a.getByText(s.settings.budgetSaved)).toBeVisible();
      await a.getByLabel(s.settings.mainStore, { exact: true }).selectOption({ label: UM });
      await expect(a.getByText(s.settings.mainStoreSaved)).toBeVisible();

      const over = new RegExp(ptPT.screens.shopping.budget.over.split('{range}')[0] ?? '');
      await a.goto('/compras');
      await expect(a.getByText(over)).toBeVisible({ timeout: 10_000 });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });

      // A2 sees the same sentence.
      const b = await ctxB.newPage();
      await b.goto('/compras');
      await expect(b.getByText(over)).toBeVisible({ timeout: 10_000 });

      // A user outside this household sees no card and none of its names.
      const signIn = await ctxF.request.post('/api/auth/sign-in/email', {
        headers,
        data: { email: USER_F.email, password: USER_F.password },
      });
      expect(signIn.status()).toBe(200);
      const f = await ctxF.newPage();
      await f.goto('/compras');
      await expect(f.getByText(over)).toHaveCount(0);
      await expect(f.locator('body')).not.toContainText(UM);
      await expect(f.locator('body')).not.toContainText(DOIS);
      const leak = await f.request.get('/api/shopping/estimate');
      expect(leak.ok()).toBe(false);
      expect(await leak.text()).not.toContain(UM);
    } finally {
      const cleanup = async (url: string, data: unknown) => {
        await a.request.post(url, { headers, data }).catch(() => undefined);
      };
      await cleanup('/api/household/context/ops', {
        ops: [
          { op: 'setBudget', cents: null },
          { op: 'setMainStore', storeId: null },
        ],
      });
      await cleanup('/api/shopping/ops', {
        ops: itemIds.map((id) => ({ op: 'remove', id, value: true, at: Date.now() })),
      });
      for (const id of storeIds) {
        await a.request.delete(`/api/stores/${id}`, { headers }).catch(() => undefined);
      }
      await ctxA.close();
      await ctxB.close();
      await ctxF.close();
    }
  });
});
