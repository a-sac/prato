import type { BrowserContext, Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { NOT_ALLOWED, USER_A, USER_C } from './users.ts';

// Criar conta, Eu → Conta and sign-out (spec 011d). Local only: on a real deployment this would
// create accounts. Tests that sign out use their own fresh sign-in, never 011c's stored sessions.
test.skip(EXTERNAL, 'needs the synthetic API; never creates accounts on a deployment');

const field = (page: Page, label: string) => page.getByLabel(label, { exact: true });
const signUpButton = (page: Page) =>
  page.getByRole('button', { name: ptPT.auth.signUp.submit, exact: true });
const signOutButton = (page: Page) =>
  page.getByRole('button', { name: ptPT.screens.me.account.signOut, exact: true });
const nav = (page: Page) => page.getByRole('navigation', { name: ptPT.nav.label });

async function signUp(page: Page, user: { name: string; email: string; password: string }) {
  await field(page, ptPT.auth.fields.name).fill(user.name);
  await field(page, ptPT.auth.fields.email).fill(user.email);
  await field(page, ptPT.auth.fields.password).fill(user.password);
  const res = page.waitForResponse((r) => r.url().endsWith('/api/auth/sign-up/email'));
  await signUpButton(page).click();
  return res;
}

async function signInForm(page: Page, user: { email: string; password: string }) {
  await field(page, ptPT.auth.fields.email).fill(user.email);
  await field(page, ptPT.auth.fields.password).fill(user.password);
  await page.getByRole('button', { name: ptPT.auth.signIn.submit, exact: true }).click();
}

/** A fresh session for this test only (sign-out revokes it server-side). */
async function freshSignIn(context: BrowserContext, baseURL: string | undefined) {
  const res = await context.request.post('/api/auth/sign-in/email', {
    headers: { origin: baseURL ?? '' },
    data: { email: USER_A.email, password: USER_A.password },
  });
  expect(res.status()).toBe(200);
}

/** Every web-storage value, IndexedDB name and Cache Storage entry, as text. */
async function storedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const out: string[] = [];
    for (const s of [localStorage, sessionStorage]) {
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i) ?? '';
        out.push(`${k}=${s.getItem(k) ?? ''}`);
      }
    }
    // Only the offline list store (042f) is expected; any other database must force this check
    // to be extended. Its records are dumped so a leak of another person's data is caught.
    const dbs = 'databases' in indexedDB ? await indexedDB.databases() : [];
    const unexpected = dbs.filter((d) => d.name !== 'prato-offline');
    if (unexpected.length > 0)
      throw new Error(`unexpected IndexedDB: ${unexpected.map((d) => d.name).join(',')}`);
    if (dbs.length > 0) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('prato-offline');
        open.onsuccess = () => {
          resolve(open.result);
        };
        open.onerror = () => {
          reject(new Error('idb_open_failed'));
        };
      });
      for (const storeName of Array.from(db.objectStoreNames)) {
        const rows = await new Promise<unknown[]>((resolve, reject) => {
          const req = db.transaction(storeName, 'readonly').objectStore(storeName).getAll();
          req.onsuccess = () => {
            resolve(req.result as unknown[]);
          };
          req.onerror = () => {
            reject(new Error('idb_read_failed'));
          };
        });
        for (const row of rows) out.push(typeof row === 'string' ? row : JSON.stringify(row));
      }
      db.close();
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        out.push(req.url);
        const res = await cache.match(req);
        const type = res?.headers.get('content-type') ?? '';
        if (res && /json|text\/plain/.test(type)) out.push(await res.text());
      }
    }
    return out.join('\n');
  });
}

test.describe('two people on one phone', () => {
  test.describe.configure({ mode: 'serial', retries: 0 });

  test('C signs up, signs out; A signs in and sees nothing of C', async ({
    page,
    errors,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run (C registers once)');
    const urls: string[] = [];
    const consoleText: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    page.on('console', (m) => consoleText.push(m.text()));

    // From Entrar through its link, so Back after sign-out has an earlier in-app entry.
    await page.goto('/entrar');
    await page.getByRole('link', { name: ptPT.auth.signUp.title }).click();
    await expect(page.locator('h1')).toHaveText(ptPT.auth.signUp.title);
    expect((await signUp(page, USER_C)).status()).toBe(200);
    // 012c: no household yet, so the guard lands on Criar casa, which has its own sign-out.
    await expect(page).toHaveURL(/\/casa\/nova$/);
    await expect(page.locator('h1')).toHaveText(ptPT.screens.household.create.title);
    await expect(nav(page)).toHaveCount(0);

    await signOutButton(page).click();
    await expect(page).toHaveURL(/\/entrar$/);
    expect(new URL(page.url()).search).toBe('');
    await expect(page.locator('h1')).toHaveText(ptPT.auth.signIn.title);
    expect((await page.request.get('/api/me')).status()).toBe(401);

    await page.goBack();
    await expect(page).toHaveURL(/\/entrar$/);
    await expect(page.locator('h1')).toHaveText(ptPT.auth.signIn.title);
    await expect(nav(page)).toHaveCount(0);

    await signInForm(page, USER_A);
    await expect(page).toHaveURL(/\/hoje$/);
    const texts: string[] = [];
    for (const name of [ptPT.nav.today, ptPT.nav.week, ptPT.nav.shopping, ptPT.nav.me]) {
      await nav(page).getByRole('link', { name }).click();
      await expect(page.locator('h1')).toHaveText(name);
      texts.push(await page.locator('body').innerText());
    }
    await expect(page.getByRole('region', { name: ptPT.screens.me.account.title })).toContainText(
      USER_A.email,
    );
    const stored = await storedText(page);
    for (const s of [USER_C.name, USER_C.email]) {
      for (const text of texts) expect(text).not.toContain(s);
      expect(stored).not.toContain(s);
    }
    const secrets = [USER_C.name, USER_C.email, USER_C.password, USER_A.email, USER_A.password];
    const encoded = secrets.flatMap((s) => [s, encodeURIComponent(s)]);
    for (const u of urls) for (const s of encoded) expect(u).not.toContain(s);
    for (const c of consoleText) for (const s of secrets) expect(c).not.toContain(s);
    // Nothing auth-related in web storage (Cache Storage holds hashed asset URLs only).
    const webStorage = await page.evaluate(() =>
      [localStorage, sessionStorage].flatMap((s) =>
        Object.keys(s).map((k) => `${k}=${s.getItem(k) ?? ''}`),
      ),
    );
    expect(webStorage.filter((v) => /session|token|auth/i.test(v))).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test('taken and non-allowlisted sign-ups look identical: copy, URL, no cookie', async ({
  page,
  context,
}) => {
  await page.goto('/criar-conta?next=%2Fcompras');
  const url = page.url();
  const alert = page.getByRole('alert');
  const texts: string[] = [];
  for (const user of [{ ...USER_A, name: 'Outra Pessoa' }, NOT_ALLOWED]) {
    const res = await signUp(page, user);
    expect(res.status()).toBe(400);
    await expect(alert).toHaveText(ptPT.auth.errors.signUpUnavailable);
    texts.push((await alert.textContent()) ?? '');
    expect(page.url()).toBe(url);
    await field(page, ptPT.auth.fields.name).clear();
    await field(page, ptPT.auth.fields.email).clear();
    await field(page, ptPT.auth.fields.password).clear();
  }
  expect(texts[0]).toBe(texts[1]);
  expect(await context.cookies()).toEqual([]);
});

test('sign-out failure: stays on /eu, alert shown, still signed in after reload', async ({
  page,
  context,
  baseURL,
}) => {
  await freshSignIn(context, baseURL);
  await page.route('**/api/auth/sign-out', (route) => route.abort());
  await page.goto('/eu');
  await expect(page.locator('h1')).toHaveText(ptPT.nav.me);
  await signOutButton(page).click();
  await expect(
    page.getByRole('region', { name: ptPT.screens.me.account.title }).getByRole('alert'),
  ).toHaveText(ptPT.screens.me.account.signOutFailed);
  await expect(page).toHaveURL(/\/eu$/);
  await expectNoAxeViolations(page);
  await page.unroute('**/api/auth/sign-out');
  await page.reload();
  await expect(page).toHaveURL(/\/eu$/);
  await expect(page.getByRole('region', { name: ptPT.screens.me.account.title })).toContainText(
    USER_A.email,
  );
});

test('autocomplete, passwordrules, 44px targets and the toggle', async ({ page }) => {
  await page.goto('/criar-conta');
  const name = field(page, ptPT.auth.fields.name);
  const email = field(page, ptPT.auth.fields.email);
  const password = field(page, ptPT.auth.fields.password);
  const toggle = page.getByRole('button', { name: ptPT.auth.password.show });
  await expect(name).toHaveAttribute('autocomplete', 'name');
  await expect(email).toHaveAttribute('autocomplete', 'username');
  await expect(email).toHaveAttribute('type', 'email');
  await expect(password).toHaveAttribute('autocomplete', 'new-password');
  await expect(password).toHaveAttribute('passwordrules', 'minlength: 12; maxlength: 128;');
  await expect(password).not.toHaveAttribute('maxlength');
  const link = page.getByRole('link', { name: ptPT.auth.signIn.title });
  for (const el of [name, email, password, toggle, signUpButton(page), link]) {
    const box = await el.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await password.fill('valor-visivel-01');
  await toggle.click();
  await expect(password).toHaveAttribute('type', 'text');
  await expect(password).toHaveValue('valor-visivel-01');
  await toggle.click();
  await expect(password).toHaveAttribute('type', 'password');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`axe clean in ${scheme}: Criar conta error and pending states`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/criar-conta');
    await signUpButton(page).click();
    await expect(field(page, ptPT.auth.fields.name)).toHaveAttribute('aria-invalid', 'true');
    await expectNoAxeViolations(page);
    await page.route('**/api/auth/sign-up/email', () => undefined);
    await field(page, ptPT.auth.fields.name).fill(USER_C.name);
    await field(page, ptPT.auth.fields.email).fill(NOT_ALLOWED.email);
    await field(page, ptPT.auth.fields.password).fill(NOT_ALLOWED.password);
    await signUpButton(page).click();
    await expect(page.getByRole('button', { name: ptPT.auth.signUp.pending })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expectNoAxeViolations(page);
  });
}

test('the Criar conta link keeps next', async ({ page }) => {
  await page.goto('/entrar?next=%2Fcompras&x=1');
  await page.getByRole('link', { name: ptPT.auth.signUp.title }).click();
  await expect(page).toHaveURL(/\/criar-conta\?next=%2Fcompras&x=1$/);
});

// Its own test (a single navigation, route registered first): chained after the link click above,
// `goto` interrupted the previous page's in-flight `/api/me` and WebKit sometimes dropped the mock.
test('a long email wraps at 360px', async ({ page }, info) => {
  test.skip(info.project.name === 'desktop', '360px projects only');
  const long = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.pt`;
  await page.route('**/api/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        user: { id: 'u-x', name: 'Pessoa X', email: long },
        household: { id: 'h-x', name: null, role: 'owner' },
      }),
    }),
  );
  await page.goto('/eu');
  await expect(page.getByRole('heading', { level: 1, name: ptPT.nav.me })).toBeVisible();
  await expect(page.getByText(long)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('sign-out works on a URL with a junk signed-looking query (013a)', async ({
  page,
  context,
  baseURL,
}) => {
  await freshSignIn(context, baseURL);
  await page.goto('/eu?sig=x&ba_param=y');
  await expect(page.locator('h1')).toHaveText(ptPT.nav.me);
  const res = page.waitForResponse((r) => r.url().endsWith('/api/auth/sign-out'));
  await signOutButton(page).click();
  const signOut = await res;
  expect(signOut.status()).toBe(200);
  expect(signOut.request().postData() ?? '').not.toContain('oauth_query');
  await expect(page).toHaveURL(/\/entrar$/);
  expect((await page.request.get('/api/me')).status()).toBe(401);
});
