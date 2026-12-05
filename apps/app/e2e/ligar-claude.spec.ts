import type { Page, Route } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { authorizePath, registerClient } from './oauth.ts';

// Eu → Ligar ao Claude (spec 014) against the synthetic API. A connects through the DCR flow and
// disconnects; B, in the same household, never sees A's connection. Local only: it registers
// clients and writes consents.
test.skip(EXTERNAL, 'needs the synthetic API; never registers clients on a deployment');

const c = ptPT.screens.claude;

/** Keeps the claude.ai callback from loading. */
async function stubCallback(page: Page) {
  await page.route('https://claude.ai/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<title>ok</title>' }),
  );
}

async function connect(args: {
  page: Page;
  playwright: Parameters<typeof registerClient>[0]['playwright'];
  baseURL: string | undefined;
  extraHTTPHeaders: Record<string, string> | undefined;
}) {
  const { page, playwright, baseURL, extraHTTPHeaders } = args;
  const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
  await stubCallback(page);
  await page.goto(authorizePath(clientId));
  await page.getByRole('button', { name: ptPT.oauth.allow, exact: true }).click();
  await page.waitForURL('https://claude.ai/**');
}

test.describe('A connects and disconnects', () => {
  test.use({ storageState: STATE.a });

  test('guide, unverified row, Desligar; axe clean in light and dark', async ({
    page,
    browser,
    playwright,
    extraHTTPHeaders,
    baseURL,
    errors,
  }) => {
    await connect({ page, playwright, baseURL, extraHTTPHeaders });

    await page.goto('/eu');
    const row = page.getByRole('main').getByRole('link', { name: c.row, exact: true });
    expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await row.click();
    await expect(page).toHaveURL(/\/eu\/claude$/);
    const h1 = page.locator('h1');
    await expect(h1).toHaveText(c.title);
    await expect(h1).toBeFocused();
    await expect(
      page.getByRole('navigation').getByRole('link', { name: ptPT.nav.me, exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('code')).toHaveText(`${new URL(page.url()).origin}/mcp`);
    await expect(page.locator('ol > li')).toHaveCount(4);

    const unverified = page.getByText(c.list.unverified, { exact: true }).first();
    await expect(unverified).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Cliente e2e');
    await expect(page.locator('body')).not.toContainText('claude.ai/api');

    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expectNoAxeViolations(page);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );

    // Privacy: while A's consent is live (A's row is on screen), B, in the same household, sees
    // the empty state and nothing of A's.
    const disconnect = page.getByRole('button', { name: /^Desligar (?!todos)/ }).first();
    await expect(disconnect).toBeVisible();
    const bContext = await browser.newContext({
      storageState: STATE.b,
      ...(baseURL ? { baseURL } : {}),
      ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
    });
    try {
      const bPage = await bContext.newPage();
      await bPage.goto('/eu/claude');
      await expect(bPage.getByText(c.list.emptyTitle, { exact: true })).toBeVisible();
      await expect(bPage.getByText(c.list.unverified, { exact: true })).toHaveCount(0);
      await expect(bPage.getByRole('button', { name: /^Desligar/ })).toHaveCount(0);
      await expectNoAxeViolations(bPage);
    } finally {
      await bContext.close();
    }

    expect((await disconnect.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await disconnect.click();
    const status = page.getByText(c.list.disconnected, { exact: true });
    await expect(status).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: c.list.title, exact: true }),
    ).toBeFocused();
    expect(errors).toEqual([]);
  });
});

test.describe('keyboard only', () => {
  test.use({ storageState: STATE.a });

  test('tab order and Desligar with the keyboard', async ({
    page,
    playwright,
    extraHTTPHeaders,
    baseURL,
    errors,
  }) => {
    await connect({ page, playwright, baseURL, extraHTTPHeaders });
    await page.goto('/eu/claude');
    const disconnect = page.getByRole('button', { name: /^Desligar (?!todos)/ }).first();
    await expect(disconnect).toBeVisible();

    const back = page.getByRole('link', { name: 'Eu', exact: true }).first();
    await back.focus();
    await expect(back).toBeFocused();
    const order = [
      page.getByRole('button', { name: ptPT.screens.claude.url.copy }),
      page.getByRole('link', { name: ptPT.screens.claude.steps.oneLink }),
    ];
    for (const target of order) {
      await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
    }
    await page.keyboard.press('Tab');
    await expect(disconnect).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByText(c.list.disconnected, { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
});
