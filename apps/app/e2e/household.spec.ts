import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { USER_D, USER_E, USER_F } from './users.ts';

// Household onboarding (spec 012c, 012e, 012f). Local only: it creates households and invites. The journey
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

const home = ptPT.screens.household.home;
const invite = ptPT.screens.household.invite;
const sharing = ptPT.screens.household.sharing;

const tokenOf = (url: string) => new URL(url).hash.slice(1);

/** The link in the read-only field (state b): shown once, focused. */
async function linkFrom(page: Page): Promise<string> {
  const field = page.getByLabel(invite.link, { exact: true });
  await expect(field).toBeFocused();
  const url = await field.inputValue();
  expect(tokenOf(url)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  return url;
}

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

/**
 * Collect CSP violations (and console errors) on every page of `context`. React Aria prepends
 * `<style>` elements at runtime; the strict CSP allows exactly those by hash (ADR-063, 012e).
 */
async function watchCsp(context: BrowserContext) {
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__csp.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample}`);
    });
  });
  const errors: string[] = [];
  context.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return {
    async expectNone(page: Page) {
      const csp = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
      expect(csp).toEqual([]);
      expect(errors.filter((e) => /content security policy/i.test(e))).toEqual([]);
    },
  };
}

/** Owner panel states and the dialog must be axe-clean in both schemes. */
async function expectAxeBothSchemes(page: Page) {
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoAxeViolations(page);
  }
}

async function expectInLowerHalf(page: Page, name: string) {
  const box = await page.getByRole('button', { name, exact: true }).boundingBox();
  const height = page.viewportSize()?.height ?? 0;
  expect(box).not.toBeNull();
  expect((box?.y ?? 0) + (box?.height ?? 0) / 2).toBeGreaterThan(height / 2);
}

test.describe('household onboarding journey', () => {
  test.describe.configure({ mode: 'serial', retries: 0 });

  test('D creates a household and invites E in Eu → Casa; E joins across sign-in; replaced, cancelled and reused links are refused', async ({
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

    // D: no household → Criar casa → Eu → Casa (012e AC9).
    const d = await newContext();
    const dCsp = await watchCsp(d);
    await d.grantPermissions(['clipboard-read', 'clipboard-write']);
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
    await expect(dPage).toHaveURL(/\/eu\/casa$/);
    await expect(dPage.locator('h1')).toHaveText(home.title);

    // D creates link 1 in the panel (state b) and copies it.
    await dPage.getByLabel(invite.email, { exact: true }).fill(USER_E.email);
    await dPage.getByRole('button', { name: invite.create, exact: true }).click();
    const link1 = await linkFrom(dPage);
    await expect(dPage.getByText(invite.onceHint)).toBeVisible();
    await dPage.getByRole('button', { name: invite.copy, exact: true }).click();
    await expect(dPage.getByRole('status').filter({ hasText: invite.copied })).toBeVisible();
    expect(await dPage.evaluate(() => navigator.clipboard.readText())).toBe(link1);
    await expectAxeBothSchemes(dPage);

    // After a reload the link is gone (state c): the invitee's email and expiry only.
    await dPage.reload();
    await expect(
      dPage.getByText(new RegExp(`^Convite para ${USER_E.email} · válido até`)),
    ).toBeVisible();
    await expect(dPage.getByLabel(invite.link)).toHaveCount(0);
    await expect(dPage.locator('body')).not.toContainText(tokenOf(link1));
    await expectAxeBothSchemes(dPage);

    // Cancel dialog by keyboard: "Manter convite" has focus; Escape keeps; focus returns.
    const cancel = dPage.getByRole('button', { name: invite.cancel, exact: true });
    await cancel.focus();
    await dPage.keyboard.press('Enter');
    const dialog = dPage.getByRole('alertdialog', { name: invite.dialog.title });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: invite.dialog.keep })).toBeFocused();
    // State (c) mounts a React Aria Button and the dialog is open: no CSP violation.
    await expect(dPage.locator('style#react-aria-pressable-style')).toHaveCount(1);
    await dCsp.expectNone(dPage);
    await expectAxeBothSchemes(dPage);
    await dPage.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: invite.dialog.confirm })).toBeFocused();
    await dPage.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: invite.dialog.keep })).toBeFocused();
    await dPage.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(cancel).toBeFocused();

    // "Criar nova ligação" replaces link 1 with link 2.
    await dPage.getByRole('button', { name: invite.newLink, exact: true }).click();
    const link2 = await linkFrom(dPage);
    expect(link2).not.toBe(link1);

    // Confirmed cancel: link 2 stops working; the panel is back to state (a); then link 3.
    await dPage.reload();
    await cancel.click();
    await dialog.getByRole('button', { name: invite.dialog.confirm }).click();
    await expect(dPage.getByRole('status').filter({ hasText: invite.cancelled })).toBeVisible();
    await expect(dPage.getByLabel(invite.email, { exact: true })).toBeFocused();
    await expectAxeBothSchemes(dPage);
    await dPage.getByLabel(invite.email, { exact: true }).fill(USER_E.email);
    await dPage.getByRole('button', { name: invite.create, exact: true }).click();
    const link3 = await linkFrom(dPage);
    const token = tokenOf(link3);
    const path = `/convite#${token}`;

    // E, signed out, opens the replaced link 1: stored, stripped, Entrar with next=/convite.
    const e = await newContext();
    const ePage = await e.newPage();
    const eWatch = watch(ePage);
    await ePage.goto(`/convite#${tokenOf(link1)}`);
    await expect(ePage).toHaveURL(/\/entrar\?next=%2Fconvite$/);
    expect(new URL(ePage.url()).searchParams.get('next')).toBe('/convite');
    expect(new URL(ePage.url()).hash).toBe('');
    expect(await storedToken(ePage)).toBe(tokenOf(link1));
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
    await expect(ePage.getByRole('alert')).toContainText(ptPT.screens.household.accept.invalid);
    expect(await storedToken(ePage)).toBeNull();

    // Link 2 was cancelled: invalid too. (A full load each time, as when opening a shared link.)
    await ePage.goto('about:blank');
    await ePage.goto(`/convite#${tokenOf(link2)}`);
    await joinButton(ePage).click();
    await expect(ePage.getByRole('alert')).toContainText(ptPT.screens.household.accept.invalid);

    // Link 3 joins and lands on Eu → Casa.
    await ePage.goto('about:blank');
    await ePage.goto(path);
    await expect(ePage).toHaveURL(/\/convite$/);
    await joinButton(ePage).click();
    await expect(ePage).toHaveURL(/\/eu\/casa$/);
    await expect(ePage.locator('h1')).toHaveText(home.title);
    expect(await storedToken(ePage)).toBeNull();
    const eMe = (await (await ePage.request.get('/api/me')).json()) as {
      household: { role: string } | null;
    };
    expect(eMe.household?.role).toBe('partner');
    await eWatch.snapshot();

    // P2/P3: E (partner) has no panel, no rename and no email of D; D's panel is gone and the
    // invitee's email went with the accepted invite.
    await expect(ePage.getByRole('list', { name: home.members })).toContainText(USER_D.name);
    await expect(ePage.getByRole('heading', { name: invite.title })).toHaveCount(0);
    await expect(ePage.getByLabel(ptPT.screens.household.rename.label)).toHaveCount(0);
    await expect(ePage.locator('body')).not.toContainText(USER_D.email);
    await expectAxeBothSchemes(ePage);
    await dPage.reload();
    await expect(dPage.getByRole('list', { name: home.members })).toContainText(USER_E.name);
    await expect(dPage.getByRole('heading', { name: invite.title })).toHaveCount(0);
    await expect(dPage.locator('body')).not.toContainText(USER_E.email);

    // 012f: E turns "Plano alimentar" on (Space) → D's reload lists it; off → D's reload does not.
    const plan = ePage.getByRole('switch', { name: sharing.plan.label, exact: true });
    await expect(plan).not.toBeChecked();
    await expect(
      ePage.getByRole('list', { name: home.members }).getByRole('listitem').filter({
        hasText: USER_D.name,
      }),
    ).toContainText(sharing.sharesNothing);
    await plan.focus();
    await ePage.keyboard.press('Space');
    await expect(ePage.getByRole('status').filter({ hasText: sharing.saved })).toBeVisible();
    await expect(plan).toBeChecked();
    await expect(plan).not.toHaveAttribute('aria-disabled');
    await expectAxeBothSchemes(ePage);
    const eRow = dPage
      .getByRole('list', { name: home.members })
      .getByRole('listitem')
      .filter({ hasText: USER_E.name });
    await dPage.reload();
    await expect(eRow).toContainText(`Partilha contigo: ${sharing.plan.label}`);
    await plan.click();
    await expect(plan).not.toBeChecked();
    await expect(plan).not.toHaveAttribute('aria-disabled');
    await expect(ePage.getByRole('status').filter({ hasText: sharing.saved })).toBeVisible();
    await dPage.reload();
    await expect(eRow).toContainText(sharing.sharesNothing);
    await expect(eRow).not.toContainText(sharing.plan.label);
    // D's own switches are D's: E's change never moved them.
    await expect(
      dPage.getByRole('switch', { name: sharing.plan.label, exact: true }),
    ).not.toBeChecked();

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
    const tokens = [link1, link2, link3].map(tokenOf);
    for (const seen of [eWatch.seen, fWatch.seen]) {
      seen.forEach((s, i) => {
        const navTo = tokens.find((tk) => s.startsWith('nav ') && s.endsWith(`#${tk}`));
        if (navTo) {
          expect(seen.slice(i + 1).some((n) => n.startsWith('nav ') && !n.includes(navTo))).toBe(
            true,
          );
        } else {
          for (const tk of tokens) expect(s).not.toContain(tk);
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
      for (const entry of history.entries) {
        for (const tk of tokens) expect(entry.url).not.toContain(tk);
      }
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
