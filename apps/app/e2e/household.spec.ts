import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { USER_D, USER_E, USER_F } from './users.ts';

// Household onboarding (spec 012c). Local only: it creates households and invites. The journey
// changes D's and E's state once per server run, so it runs on `mobile-360` only (like 011d's).
test.skip(EXTERNAL, 'needs the synthetic API; never creates households on a deployment');

const INVITE_KEY = 'prato.invite';
interface User {
  email: string;
  password: string;
}

async function signInRequest(request: APIRequestContext, baseURL: string | undefined, u: User) {
  const res = await request.post('/api/auth/sign-in/email', {
    headers: { origin: baseURL ?? '' },
    data: { email: u.email, password: u.password },
  });
  expect(res.status()).toBe(200);
}

const storedToken = (page: Page) => page.evaluate((k) => sessionStorage.getItem(k), INVITE_KEY);

const joinButton = (page: Page) =>
  page.getByRole('button', { name: ptPT.screens.household.accept.submit, exact: true });

/** P1: every request URL, console line and title the page produced. */
function watch(page: Page) {
  const seen: string[] = [];
  page.on('request', (r) => seen.push(r.url()));
  page.on('console', (m) => seen.push(m.text()));
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) seen.push(`nav ${f.url()}`);
  });
  return {
    seen,
    async snapshot() {
      seen.push(`title ${await page.title()}`, `url ${page.url()}`);
    },
  };
}

async function expectInLowerHalf(page: Page, name: string) {
  const box = await page.getByRole('button', { name, exact: true }).boundingBox();
  const height = page.viewportSize()?.height ?? 0;
  expect(box).not.toBeNull();
  expect((box?.y ?? 0) + (box?.height ?? 0) / 2).toBeGreaterThan(height / 2);
}

test.describe('household onboarding journey', () => {
  test.describe.configure({ mode: 'serial', retries: 0 });

  test('D creates a household and invites E; E joins across sign-in; reuse and F are refused', async ({
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(
      info.project.name !== 'mobile-360',
      'one journey per server run (state changes once)',
    );
    const contexts: BrowserContext[] = [];
    const newContext = async () => {
      const c = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        viewport: { width: 360, height: 640 },
      });
      contexts.push(c);
      return c;
    };

    // D: no household → Criar casa → Hoje.
    const d = await newContext();
    await signInRequest(d.request, baseURL, USER_D);
    const dPage = await d.newPage();
    await dPage.goto('/hoje');
    await expect(dPage).toHaveURL(/\/casa\/nova$/);
    await expect(dPage.locator('h1')).toHaveText(ptPT.screens.household.create.title);
    await expectInLowerHalf(dPage, ptPT.screens.household.create.submit);
    await dPage.getByLabel(ptPT.screens.household.create.name, { exact: true }).fill('Casa Teste');
    await dPage
      .getByRole('button', { name: ptPT.screens.household.create.submit, exact: true })
      .click();
    await expect(dPage).toHaveURL(/\/hoje$/);
    await expect(dPage.locator('h1')).toHaveText(ptPT.nav.today);

    // D creates the invite link for E through the API (the panel is 012e).
    const created = await dPage.request.post('/api/household/invite', {
      headers: { origin: baseURL ?? '' },
      data: { email: USER_E.email },
    });
    expect(created.status()).toBe(201);
    const { url } = (await created.json()) as { url: string };
    const token = new URL(url).hash.slice(1);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const path = `/convite#${token}`;

    // E, signed out, opens the link: stored, stripped, Entrar with next=/convite exactly.
    const e = await newContext();
    const ePage = await e.newPage();
    const eWatch = watch(ePage);
    await ePage.goto(path);
    await expect(ePage).toHaveURL(/\/entrar\?next=%2Fconvite$/);
    expect(new URL(ePage.url()).searchParams.get('next')).toBe('/convite');
    expect(new URL(ePage.url()).hash).toBe('');
    expect(await storedToken(ePage)).toBe(token);
    await eWatch.snapshot();
    await ePage.getByLabel(ptPT.auth.fields.email, { exact: true }).fill(USER_E.email);
    await ePage.getByLabel(ptPT.auth.fields.password, { exact: true }).fill(USER_E.password);
    await ePage.getByRole('button', { name: ptPT.auth.signIn.submit, exact: true }).click();
    await expect(ePage).toHaveURL(/\/convite$/);
    await expect(ePage.locator('h1')).toHaveText(ptPT.screens.household.accept.title);
    await expect(ePage.getByText(ptPT.screens.household.accept.privacy)).toBeVisible();
    await expectInLowerHalf(ePage, ptPT.screens.household.accept.submit);
    await eWatch.snapshot();
    expect(eWatch.seen.filter((s) => s.includes('/api/invites/accept'))).toEqual([]);
    await joinButton(ePage).click();
    await expect(ePage).toHaveURL(/\/hoje$/);
    await expect(ePage.locator('h1')).toHaveText(ptPT.nav.today);
    expect(await storedToken(ePage)).toBeNull();
    const eMe = (await (await ePage.request.get('/api/me')).json()) as {
      household: { role: string } | null;
    };
    expect(eMe.household?.role).toBe('partner');
    await eWatch.snapshot();

    // F opens the same link: the one uniform invalid copy, token dropped.
    const f = await newContext();
    await signInRequest(f.request, baseURL, USER_F);
    const fPage = await f.newPage();
    const fWatch = watch(fPage);
    await fPage.goto(path);
    await expect(fPage).toHaveURL(/\/convite$/);
    await joinButton(fPage).click();
    await expect(fPage.getByRole('alert')).toContainText(ptPT.screens.household.accept.invalid);
    await expect(
      fPage.getByRole('link', { name: ptPT.screens.household.accept.createHousehold }),
    ).toBeVisible();
    expect(await storedToken(fPage)).toBeNull();
    await fWatch.snapshot();

    // E reopens the link: already in a household, no request.
    await ePage.goto(path);
    await expect(ePage).toHaveURL(/\/convite$/);
    await expect(
      ePage.getByRole('status').filter({ hasText: ptPT.screens.household.accept.already }),
    ).toBeVisible();
    await expect(joinButton(ePage)).toHaveCount(0);
    expect(await storedToken(ePage)).toBeNull();
    await eWatch.snapshot();

    // P1: the token appears only in the navigation event(s) of a `goto` of the link, and each is
    // followed by a navigation to the stripped URL; every other request, log, title and URL is
    // free of it. The history entries are checked below.
    for (const seen of [eWatch.seen, fWatch.seen]) {
      seen.forEach((s, i) => {
        if (s.startsWith('nav ') && s.endsWith(`#${token}`)) {
          expect(seen.slice(i + 1).some((n) => n.startsWith('nav ') && !n.includes(token))).toBe(
            true,
          );
        } else {
          expect(s).not.toContain(token);
        }
      });
    }
    for (const page of [ePage, fPage]) {
      // Chromium only: WebKit has no way to list history entries.
      if (page.context().browser()?.browserType().name() !== 'chromium') continue;
      const cdp = await page.context().newCDPSession(page);
      const history = (await cdp.send('Page.getNavigationHistory')) as {
        entries: { url: string }[];
      };
      for (const entry of history.entries) expect(entry.url).not.toContain(token);
    }
    for (const c of contexts) await c.close();
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`F (no household): /hoje → Criar casa; axe clean in ${scheme} on Criar casa and the invalid invite`, async ({
    page,
    context,
    baseURL,
    errors,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await signInRequest(context.request, baseURL, USER_F);
    await page.goto('/hoje');
    await expect(page).toHaveURL(/\/casa\/nova$/);
    await expect(page.locator('h1')).toHaveText(ptPT.screens.household.create.title);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expectNoAxeViolations(page);
    await page.goto('/convite');
    await expect(page.locator('h1')).toHaveText(ptPT.screens.household.accept.title);
    await expect(page.getByRole('alert')).toContainText(ptPT.screens.household.accept.invalid);
    await expectNoAxeViolations(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );
    expect(errors).toEqual([]);
  });
}
