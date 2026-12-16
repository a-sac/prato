import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import { connectClaude } from './mcp.ts';
import { personContext, unique } from './acceptance/support.ts';

// Spec 063c: A's Claude records one `web` price through the `prices` tool (real OAuth, helper of
// 066a); B opens the store page and sees it labelled by source and confidence. Local only: it
// registers an OAuth client and writes a household store.
test.skip(EXTERNAL, 'needs the synthetic API; never registers clients on a deployment');

const s = ptPT.screens.shopping.stores;

// Own store and own product: the household shares prices across stores, and a price far from what
// other specs recorded for the same product is held back as a jump (×3), so Arroz cru is avoided.
test('A records a web price through Claude; B sees it as a low-confidence web price', async ({
  browser,
  playwright,
  baseURL,
  extraHTTPHeaders,
}) => {
  const store = `Loja Web ${unique()}`;
  const claudeA = await connectClaude({
    browser,
    playwright,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.a,
  });
  const ctxA = await personContext({ browser, baseURL, extraHTTPHeaders, storageState: STATE.a });
  const ctxB = await personContext({
    browser,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.b,
    viewport: { width: 360, height: 640 },
  });
  try {
    // The origin guard rejects unsafe API calls without a trusted Origin (403 forbidden_origin).
    const made = await ctxA.request.post('/api/stores', {
      headers: { origin: baseURL ?? '' },
      data: { name: store },
    });
    expect(made.status()).toBe(201);
    const { store: created } = (await made.json()) as { store: { id: string } };

    const stale = await claudeA.call('prices', { action: 'stale' });
    expect(stale.isError).toBe(false);
    const saved = await claudeA.call('prices', {
      action: 'record',
      origin: 'web',
      prices: [{ store, product: 'Flocos de aveia', cents: 189, pack: '1 kg' }],
    });
    expect(saved.json).toMatchObject({ saved: 1, failed: [] });

    const b = await ctxB.newPage();
    await b.goto(`/compras/lojas/${created.id}`);
    await expect(b.getByRole('heading', { name: 'Flocos de aveia' })).toBeVisible();
    await expect(b.getByText(s.source.web).first()).toBeVisible();
    await expect(b.getByText(s.confidence.low).first()).toBeVisible();
    await expectNoAxeViolations(b);
  } finally {
    await claudeA.dispose();
    await ctxA.close();
    await ctxB.close();
  }
});
