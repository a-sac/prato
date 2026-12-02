import { createHash, randomBytes } from 'node:crypto';
import type { Page, PlaywrightWorkerArgs, Route } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { USER_A } from './users.ts';

// The OAuth consent screen (spec 013a) against the synthetic API. A DCR test client uses
// claude.ai's callback; `page.route` captures the callback, so the test never reaches claude.ai.
// Local only: it registers clients and signs in synthetic users.
test.skip(EXTERNAL, 'needs the synthetic API; never registers clients on a deployment');

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/**
 * Registers like a real DCR client: server to server, with no cookies and no `Origin` (the test's
 * `request` carries A's session, and Better Auth rejects a cookie without an `Origin`). Keeps the
 * test's own client IP header.
 */
async function registerClient({
  playwright,
  baseURL,
  extraHTTPHeaders,
}: {
  playwright: PlaywrightWorkerArgs['playwright'];
  baseURL: string | undefined;
  extraHTTPHeaders: Record<string, string> | undefined;
}): Promise<string> {
  const client = await playwright.request.newContext({
    // The test runner would otherwise apply the describe's `storageState` here too.
    storageState: { cookies: [], origins: [] },
    ...(baseURL ? { baseURL } : {}),
    ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
  });
  const res = await client.post('/api/auth/oauth2/register', {
    data: {
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      client_name: 'Cliente e2e',
    },
  });
  expect(res.status()).toBe(201);
  const { client_id } = (await res.json()) as { client_id: string };
  await client.dispose();
  return client_id;
}

function authorizePath(clientId: string, redirectUri = CALLBACK): string {
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state: 'estado-e2e',
    scope: 'prato offline_access',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return `/api/auth/oauth2/authorize?${q.toString()}`;
}

/** Captures the claude.ai callback URL instead of loading it. */
async function captureCallback(page: Page): Promise<() => URL | null> {
  let captured: URL | null = null;
  await page.route('https://claude.ai/**', (route: Route) => {
    captured = new URL(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>ok</title>' });
  });
  return () => captured;
}

const allow = (page: Page) => page.getByRole('button', { name: ptPT.oauth.allow, exact: true });
const deny = (page: Page) => page.getByRole('button', { name: ptPT.oauth.deny, exact: true });
const notYou = (page: Page) => page.getByRole('button', { name: ptPT.oauth.notYou, exact: true });
const goToApp = (page: Page) => page.getByRole('link', { name: ptPT.oauth.goToApp, exact: true });

async function expectCallback(get: () => URL | null, baseURL: string | undefined) {
  await expect
    .poll(() => {
      const u = get();
      return u ? `${u.origin}${u.pathname}` : null;
    })
    .toBe(CALLBACK);
  const url = get();
  expect(url?.searchParams.get('state')).toBe('estado-e2e');
  expect(url?.searchParams.get('iss')).toBe(`${baseURL ?? ''}/api/auth`);
  return url;
}

test.describe('signed in as A', () => {
  test.use({ storageState: STATE.a });

  test('Permitir sends the code and iss to the claude.ai callback; screen is accessible', async ({
    page,
    playwright,
    extraHTTPHeaders,
    baseURL,
    errors,
  }) => {
    const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
    const callback = await captureCallback(page);
    await page.goto(authorizePath(clientId));
    await expect(page).toHaveURL(/\/autorizar\?.*sig=/);
    const h1 = page.getByRole('heading', { level: 1 });
    await expect(h1).toHaveText(ptPT.oauth.title);
    await expect(h1).toBeFocused();
    // A DCR client is never labelled Claude, even with claude.ai's callback (S2).
    await expect(page.getByText(ptPT.oauth.client.unverified)).toBeVisible();
    await expect(page.getByText('Cliente e2e')).toHaveCount(0);
    await expect(page.getByText(ptPT.oauth.client.claude)).toHaveCount(0);
    // Whose account is being connected (S1): own name only.
    await expect(
      page.getByText(ptPT.oauth.signedInAs.replace('{name}', USER_A.name)),
    ).toBeVisible();
    await expect(page.locator('body')).not.toContainText(USER_A.email);
    await expect(
      page.getByText(ptPT.oauth.redirectTo.replace('{host}', 'claude.ai')),
    ).toBeVisible();
    await expect(page.getByText(ptPT.oauth.onlyYou)).toBeVisible();
    await expect(page.getByText(ptPT.oauth.loopback)).toHaveCount(0);
    for (const b of [allow(page), deny(page), notYou(page)]) {
      expect((await b.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await expectNoAxeViolations(page);
    await allow(page).click();
    const url = await expectCallback(callback, baseURL);
    expect(url?.searchParams.get('code')).toBeTruthy();
    expect(url?.searchParams.get('error')).toBeNull();
    expect(errors).toEqual([]);
  });

  test('Recusar sends access_denied', async ({ page, playwright, baseURL, extraHTTPHeaders }) => {
    const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
    const callback = await captureCallback(page);
    await page.goto(authorizePath(clientId));
    await deny(page).click();
    const url = await expectCallback(callback, baseURL);
    expect(url?.searchParams.get('error')).toBe('access_denied');
    expect(url?.searchParams.get('code')).toBeNull();
  });

  test('a tampered signed query shows the invalid copy and no buttons', async ({
    page,
    playwright,
    baseURL,
    extraHTTPHeaders,
  }) => {
    const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
    await page.goto(authorizePath(clientId));
    await expect(allow(page)).toBeVisible();
    const tampered = new URL(page.url());
    tampered.searchParams.set('state', 'outro-estado');
    await page.goto(tampered.pathname + tampered.search);
    await expect(page.getByText(ptPT.oauth.invalid.body)).toBeVisible();
    await expect(allow(page)).toHaveCount(0);
    await expectNoAxeViolations(page);
  });

  test('a redirect_uri the client did not register lands on the invalid copy', async ({
    page,
    playwright,
    baseURL,
    extraHTTPHeaders,
  }) => {
    const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    await page.goto(authorizePath(clientId, 'http://127.0.0.1:9/outro'));
    await expect(page).toHaveURL(/\/autorizar\?error=/);
    await expect(page.locator('h1')).toHaveText(ptPT.oauth.invalid.title);
    await expect(page.getByText(ptPT.oauth.invalid.body)).toBeVisible();
    await expect(page.locator('body')).not.toContainText('redirect_uri');
    expect(urls.filter((u) => u.startsWith('http://127.0.0.1:9/'))).toEqual([]);
    await expect(goToApp(page)).toBeVisible();
    expect((await goToApp(page).boundingBox())?.height).toBeGreaterThanOrEqual(44);
  });

  test('authorize answering 429/5xx lands on the unavailable state, not the invalid one', async ({
    page,
    playwright,
    baseURL,
    extraHTTPHeaders,
  }) => {
    const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
    // The server maps an upstream 429/5xx to this exact redirect (`authorizeErrorRedirect`,
    // covered by its contract test); here the browser follows it.
    await page.route(/\/api\/auth\/oauth2\/authorize\?/, (route: Route) =>
      route.fulfill({
        status: 302,
        headers: { location: '/autorizar?error=temporarily_unavailable&error_description=x_y' },
      }),
    );
    await page.goto(authorizePath(clientId));
    await expect(page).toHaveURL(/\/autorizar\?error=temporarily_unavailable/);
    await expect(page.locator('h1')).toHaveText(ptPT.oauth.unavailable.title);
    await expect(page.getByText(ptPT.oauth.unavailable.body)).toBeVisible();
    await expect(page.getByText(ptPT.oauth.invalid.body)).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('x_y');
    await expectNoAxeViolations(page);
    await goToApp(page).click();
    await expect(page).toHaveURL(/\/hoje$/);
  });
});

test('"Não és tu?" signs out and continues the same request through Entrar', async ({
  page,
  context,
  playwright,
  baseURL,
  extraHTTPHeaders,
}) => {
  // A fresh session for this test only: signing out revokes it server-side.
  const signIn = await context.request.post('/api/auth/sign-in/email', {
    headers: { origin: baseURL ?? '' },
    data: { email: USER_A.email, password: USER_A.password },
  });
  expect(signIn.status()).toBe(200);
  const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
  await page.goto(authorizePath(clientId));
  await expect(allow(page)).toBeVisible();
  const consentQuery = new URL(page.url()).search;
  await notYou(page).click();
  await expect(page).toHaveURL(/\/entrar\?.*sig=/);
  expect(new URL(page.url()).search).toBe(consentQuery);
  await expect(page.locator('h1')).toHaveText(ptPT.auth.signIn.title);
  expect((await page.request.get('/api/me')).status()).toBe(401);
});

test('signed out: authorize → Entrar → sign in as A → consent → callback', async ({
  page,
  playwright,
  extraHTTPHeaders,
  baseURL,
  errors,
}) => {
  const clientId = await registerClient({ playwright, baseURL, extraHTTPHeaders });
  const callback = await captureCallback(page);
  await page.goto(authorizePath(clientId));
  await expect(page).toHaveURL(/\/entrar\?.*sig=/);
  await page.getByLabel(ptPT.auth.fields.email, { exact: true }).fill(USER_A.email);
  await page.getByLabel(ptPT.auth.fields.password, { exact: true }).fill(USER_A.password);
  await page.getByRole('button', { name: ptPT.auth.signIn.submit, exact: true }).click();
  await expect(page).toHaveURL(/\/autorizar\?.*sig=/);
  await expect(page.locator('h1')).toHaveText(ptPT.oauth.title);
  await allow(page).click();
  const url = await expectCallback(callback, baseURL);
  expect(url?.searchParams.get('code')).toBeTruthy();
  expect(errors).toEqual([]);
});
