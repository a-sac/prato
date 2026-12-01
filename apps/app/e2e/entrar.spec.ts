import type { Page, Request } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, test } from './fixtures.ts';
import { USER_A } from './users.ts';

// Entrar against the synthetic API (spec 011b). Local only: previews have no synthetic users.
test.skip(EXTERNAL, 'needs the synthetic users');

/** Synthetic: A's password with a suffix, so it is wrong by construction. */
const WRONG = `${USER_A.password}-x`;

const email = (page: Page) => page.getByLabel(ptPT.auth.fields.email, { exact: true });
const password = (page: Page) => page.getByLabel(ptPT.auth.fields.password, { exact: true });
const submit = (page: Page) =>
  page.getByRole('button', { name: ptPT.auth.signIn.submit, exact: true });
const toggle = (page: Page) => page.getByRole('button', { name: ptPT.auth.password.show });

async function signIn(page: Page, user: { email: string; password: string }) {
  await email(page).fill(user.email);
  await password(page).fill(user.password);
  const res = page.waitForResponse((r) => r.url().endsWith('/api/auth/sign-in/email'));
  await submit(page).click();
  return res;
}

test('signed out /semana?x=1 → Entrar → sign in as A → /semana?x=1', async ({ page, errors }) => {
  await page.goto('/semana?x=1');
  await expect(page).toHaveURL(/\/entrar\?next=%2Fsemana%3Fx%3D1$/);
  await expect(page.locator('h1')).toHaveText(ptPT.auth.signIn.title);
  await signIn(page, USER_A);
  await expect(page).toHaveURL(/\/semana\?x=1$/);
  await expect(page.locator('h1')).toHaveText(ptPT.nav.week);
  expect(errors).toEqual([]);
});

for (const next of ['https://evil.example/', '/\\evil.example']) {
  test(`next=${next} lands on /hoje without contacting evil.example`, async ({ page }) => {
    const urls: string[] = [];
    page.on('request', (r: Request) => urls.push(r.url()));
    await page.goto(`/entrar?next=${encodeURIComponent(next)}`);
    await signIn(page, USER_A);
    await expect(page).toHaveURL(/\/hoje$/);
    await expect(page.locator('h1')).toHaveText(ptPT.nav.today);
    expect(urls.filter((u) => new URL(u).hostname.includes('evil.example'))).toEqual([]);
  });
}

test('unknown email and wrong password give identical copy, no URL change, no cookie', async ({
  page,
  context,
}) => {
  await page.goto('/entrar?next=%2Fcompras');
  const url = page.url();
  const alert = page.getByRole('alert');
  const texts: string[] = [];
  for (const creds of [
    { email: 'ninguem@example.com', password: USER_A.password },
    { email: USER_A.email, password: WRONG },
  ]) {
    const res = await signIn(page, creds);
    expect(res.status()).toBe(401);
    await expect(alert).toHaveText(ptPT.auth.errors.invalidCredentials);
    texts.push((await alert.textContent()) ?? '');
    expect(page.url()).toBe(url);
  }
  expect(texts[0]).toBe(texts[1]);
  expect(await context.cookies()).toEqual([]);
});

test('the 6th wrong attempt shows the rate-limit copy', async ({ page }) => {
  await page.goto('/entrar');
  const wrong = { email: USER_A.email, password: WRONG };
  for (let i = 0; i < 5; i++) {
    expect((await signIn(page, wrong)).status()).toBe(401);
    await expect(submit(page)).not.toHaveAttribute('aria-disabled');
  }
  expect((await signIn(page, wrong)).status()).toBe(429);
  await expect(page.getByRole('alert')).toHaveText(ptPT.auth.errors.rateLimited);
});

test.describe('signed in', () => {
  test.use({ storageState: STATE.a });

  test('/entrar?next=%2Fcompras → /compras', async ({ page }) => {
    await page.goto('/entrar?next=%2Fcompras');
    await expect(page).toHaveURL(/\/compras$/);
    await expect(page.locator('h1')).toHaveText(ptPT.nav.shopping);
  });
});

test('autocomplete attributes and the show/hide toggle', async ({ page }) => {
  await page.goto('/entrar');
  await expect(email(page)).toHaveAttribute('autocomplete', 'username');
  await expect(email(page)).toHaveAttribute('type', 'email');
  await expect(password(page)).toHaveAttribute('autocomplete', 'current-password');
  await expect(password(page)).toHaveAttribute('type', 'password');
  for (const el of [email(page), password(page), toggle(page), submit(page)]) {
    const box = await el.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  const box = await toggle(page).boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  await password(page).fill('valor-visivel-01');
  await toggle(page).click();
  await expect(password(page)).toHaveAttribute('type', 'text');
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(password(page)).toHaveValue('valor-visivel-01');
  await toggle(page).click();
  await expect(password(page)).toHaveAttribute('type', 'password');
  await expect(password(page)).toHaveValue('valor-visivel-01');
});

test('after sign-in: no credentials in storage, URLs or console; HttpOnly cookie', async ({
  page,
  errors,
}) => {
  const urls: string[] = [];
  const consoleText: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  page.on('console', (m) => consoleText.push(m.text()));
  await page.goto('/entrar');
  await signIn(page, USER_A);
  await expect(page).toHaveURL(/\/hoje$/);
  await expect(page.locator('h1')).toHaveText(ptPT.nav.today);
  const secrets = [USER_A.email, encodeURIComponent(USER_A.email), USER_A.password];
  for (const u of urls) for (const s of secrets) expect(u).not.toContain(s);
  for (const c of consoleText) for (const s of secrets) expect(c).not.toContain(s);
  const stored = await page.evaluate(async () => {
    const values = [
      ...Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k) ?? ''}`),
      ...Object.keys(sessionStorage).map((k) => `${k}=${sessionStorage.getItem(k) ?? ''}`),
    ];
    const dbs = 'databases' in indexedDB ? await indexedDB.databases() : [];
    return { values, dbs: dbs.map((d) => d.name ?? '') };
  });
  for (const v of stored.values) for (const s of secrets) expect(v).not.toContain(s);
  expect(stored.values.filter((v) => /session|token|auth/i.test(v))).toEqual([]);
  expect(stored.dbs).toEqual([]);
  const cookie = await page.evaluate(() => document.cookie);
  expect(cookie).not.toMatch(/session_token/);
  expect(urls.some((u) => u.includes('/get-session'))).toBe(false);
  expect(errors).toEqual([]);
});
