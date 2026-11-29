import { expect, test } from './fixtures.ts';
import { ptPT } from '../src/i18n/pt-PT.ts';

test('AC7 manifest is served with its content type and no-cache', async ({ request }) => {
  const res = await request.get('/manifest.webmanifest');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type'] ?? '').toContain('application/manifest+json');
  expect(res.headers()['cache-control'] ?? '').toContain('no-cache');
  const body = (await res.json()) as { name: string; lang: string };
  expect(body.name).toBe(ptPT.app.name);
  expect(body.lang).toBe('pt-PT');
});

test('AC7 sw.js is served with no-cache', async ({ request }) => {
  const res = await request.get('/sw.js');
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control'] ?? '').toContain('no-cache');
});

test('AC7 the service worker registers on /hoje', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'service worker registration is flaky in headless WebKit');
  await page.goto('/hoje');
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(scope).toMatch(/\/$/);
});
