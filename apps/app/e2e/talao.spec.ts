import type { BrowserContext, FileChooser, Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, collectErrors, expect, expectNoAxeViolations, test } from './fixtures.ts';
import {
  NON_ITEM_MARKERS,
  buildPdf,
  drawReceiptPng,
  receiptDate,
  receiptRows,
  type ReceiptRow,
} from './receipt-files.ts';
import { fmt } from './shopping.ts';

// Receipts (spec 062f): a synthetic PDF and a synthetic photo, read on the device, against the
// production CSP of the built output. A and B are the synthetic users of one household. Runs on the
// two mobile projects (Chromium and WebKit); the synthetic files never contain real data.
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const r = ptPT.screens.shopping.receipt;
const st = ptPT.screens.shopping.stores;
const ITEM_COUNT = 3;

interface Seen {
  url: string;
  method: string;
  body: string | null;
}

/** Records every request and the CSP of every `/ocr/` response of a context. */
function record(ctx: BrowserContext) {
  const requests: Seen[] = [];
  const ocrCsp: string[] = [];
  ctx.on('request', (req) => {
    requests.push({ url: req.url(), method: req.method(), body: req.postData() });
  });
  ctx.on('response', (res) => {
    if (res.url().includes('/ocr/'))
      ocrCsp.push(res.headers()['content-security-policy'] ?? '(none)');
  });
  return { requests, ocrCsp };
}

async function pickProduct(page: Page, row: ReturnType<Page['locator']>, name: string) {
  await row.getByRole('button', { name: new RegExp(r.chooseProduct) }).click();
  const field = row.getByRole('combobox');
  const option = page.getByRole('option', { name: new RegExp(`Adicionar «${name}»`) });
  await field.focus();
  await page.keyboard.type(name);
  await expect(option).toBeVisible();
  await expect(async () => {
    await page.keyboard.press('ArrowDown');
    await expect(option).toHaveAttribute('data-focused', 'true', { timeout: 200 });
  }).toPass({ timeout: 5000 });
  await page.keyboard.press('Enter');
  await expect(row.getByText(fmt(r.linked, { name }))).toBeVisible();
}

test.describe('Importar talão', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile phones only');

  test('PDF: A confirms two rows, B sees them, undo; photo: real OCR reaches the review; nothing leaves the device', async ({
    browser,
    baseURL,
  }, testInfo) => {
    test.setTimeout(240_000);
    const tag = `${testInfo.project.name.replaceAll('-', '')}${String(testInfo.repeatEachIndex)}${String(testInfo.retry)}`;
    const STORE = `Loja Um ${tag}`;
    const items = [
      { name: `ZZREC UM ${tag.toUpperCase()}`, price: '1,89', product: `Zzrec um ${tag}` },
      { name: `ZZREC DOIS ${tag.toUpperCase()}`, price: '0,89', product: `Zzrec dois ${tag}` },
      { name: `ZZREC TRES ${tag.toUpperCase()}`, price: '1,29', product: '' },
    ];
    const rows: ReceiptRow[] = receiptRows(
      items.map(({ name, price }) => ({ name, price })),
      receiptDate(new Date()),
    );
    const pdf = buildPdf(rows);
    const ticked = items.slice(0, 2);
    const left = items[2];
    if (!left) throw new Error('fixture');

    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    const errors: string[] = [];
    const seen = record(ctxA);
    try {
      const a = await ctxA.newPage();
      collectErrors(a, errors);
      await a.addInitScript(() => {
        (window as unknown as { csp: string[] }).csp = [];
        document.addEventListener('securitypolicyviolation', (e) => {
          (window as unknown as { csp: string[] }).csp.push(e.violatedDirective);
        });
      });

      // A store, then the screen from Compras' link.
      await a.goto('/compras/lojas');
      await a.getByLabel(st.name).fill(STORE);
      await a.getByRole('button', { name: st.add }).click();
      await expect(a.getByRole('listitem').filter({ hasText: STORE })).toBeVisible();
      // Each navigation waits for the page's requests to settle: a load cut short by the next one
      // aborts its fetches, which WebKit and the session query report as console errors.
      await a.waitForLoadState('networkidle');
      await a.goto('/compras');
      await a.getByRole('link', { name: r.link }).click();
      await expect(a.locator('h1')).toHaveText(r.title);
      await a.waitForLoadState('networkidle');
      const doc = await a.reload();
      const csp = doc?.headers()['content-security-policy'] ?? '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).not.toContain('wasm-unsafe-eval');
      await expect(a.locator('h1')).toHaveText(r.title);
      await expectNoAxeViolations(a);

      // Pick the PDF: read, review, focus on "Rever talão".
      await a
        .getByLabel(r.pick)
        .setInputFiles({ name: 'talao.pdf', mimeType: 'application/pdf', buffer: pdf });
      const review = a.getByRole('heading', { name: r.review });
      await expect(review).toBeFocused({ timeout: 30_000 });
      await a.getByLabel(r.store).selectOption({ label: STORE });
      await expect(
        a.getByText(fmt(r.sumMatches, { total: '4,07 €'.replace(' ', ' ') })),
      ).toBeVisible();
      const list = a.getByRole('list', { name: r.lines });
      await expect(list.locator(':scope > li')).toHaveCount(ITEM_COUNT);
      expect(seen.requests.filter((q) => q.url.includes('/api/prices/receipt'))).toHaveLength(0);

      for (const it of ticked) {
        const row = list.locator(':scope > li').filter({
          has: a.getByRole('checkbox', { name: fmt(r.tick, { text: it.name }), exact: true }),
        });
        await pickProduct(a, row, it.product);
        const pack = row.getByLabel(new RegExp(`^${st.packSize.split('(')[0] ?? ''}`));
        if (await pack.count()) await pack.first().fill('1');
        await row.getByRole('checkbox').setChecked(true);
      }
      const leftRow = list.locator(':scope > li').filter({
        has: a.getByRole('checkbox', { name: fmt(r.tick, { text: left.name }), exact: true }),
      });
      await leftRow.getByRole('checkbox').setChecked(false);

      // Layout and axe in the review, light and dark; text at 200 %.
      expect(
        await a.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        ),
      ).toBe(false);
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'dark' });
      await expectNoAxeViolations(a);
      await a.emulateMedia({ colorScheme: 'light' });
      await a.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      expect(
        await a.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        ),
      ).toBe(false);
      await a.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });

      // Nothing is saved before the tap.
      expect(seen.requests.filter((q) => q.url.includes('/api/prices/receipt'))).toHaveLength(0);
      const save = a.getByRole('button', { name: fmt(r.saveMany, { n: 2 }) });
      await save.click();
      await expect(a.getByText(fmt(r.savedMany, { n: 2, store: STORE }))).toBeVisible();
      await expect(a.getByRole('button', { name: r.undo })).toBeFocused();
      await expectNoAxeViolations(a);

      // B sees the household prices.
      const b = await ctxB.newPage();
      await b.goto('/compras/lojas');
      await b
        .getByRole('listitem')
        .filter({ hasText: STORE })
        .getByRole('link', { name: new RegExp(st.viewPrices) })
        .click();
      for (const it of ticked) {
        const card = b
          .getByRole('listitem')
          .filter({ has: b.getByRole('heading', { name: new RegExp(`^${it.product}( \\(|$)`) }) });
        await expect(card.getByText(new RegExp(it.price)).first()).toBeVisible();
        await expect(card.getByText(st.noPrice)).toHaveCount(0);
      }
      await expect(b.getByRole('heading', { name: new RegExp(left.name, 'i') })).toHaveCount(0);

      // Undo: A's prices go (AC9 deletes the points; the store products stay, without a price and
      // without the receipt label), B sees that after a reload.
      await a.getByRole('button', { name: r.undo }).click();
      await expect(a.getByText(r.undone)).toBeVisible();
      await b.reload();
      for (const it of ticked) {
        const card = b
          .getByRole('listitem')
          .filter({ has: b.getByRole('heading', { name: new RegExp(`^${it.product}( \\(|$)`) }) });
        await expect(card.getByText(st.noPrice)).toBeVisible();
      }
      await expect(b.getByRole('button', { name: new RegExp(st.deletePrice) })).toHaveCount(0);

      // Photo: real OCR on the production CSP reaches the review. Nothing is saved.
      const draw = await ctxA.newPage();
      await draw.goto('about:blank');
      const base64 = await draw.evaluate(drawReceiptPng, rows);
      await draw.close();
      const png = Buffer.from(base64, 'base64');
      await a
        .getByLabel(r.pick)
        .setInputFiles({ name: 'talao.png', mimeType: 'image/png', buffer: png });
      await expect(a.getByRole('progressbar')).toBeVisible();
      await expect(a.getByRole('heading', { name: r.review })).toBeFocused({ timeout: 150_000 });
      await expect(
        a.getByRole('list', { name: r.lines }).locator(':scope > li').first(),
      ).toBeVisible();
      await expect(a.getByText(r.photoRow).first()).toBeVisible();
      await expectNoAxeViolations(a);
      await a.getByRole('button', { name: r.discard }).click();
      await expect(a.getByText(r.discarded)).toBeVisible();

      // The recorder: one save, nothing off-origin, no file bytes or non-item text anywhere.
      expect(await a.evaluate(() => (window as unknown as { csp: string[] }).csp)).toEqual([]);
      const origin = new URL(a.url()).origin;
      const http = seen.requests.filter((q) => /^https?:/.test(q.url));
      expect(http.filter((q) => new URL(q.url).origin !== origin)).toEqual([]);
      const saves = seen.requests.filter(
        (q) => q.method === 'POST' && q.url.endsWith('/api/prices/receipt'),
      );
      expect(saves).toHaveLength(1);
      const sent = JSON.parse(saves[0]?.body ?? '{}') as {
        points: { label: string }[];
        header?: unknown;
      };
      expect(sent.points.map((p) => p.label.toUpperCase()).sort()).toEqual(
        ticked.map((t) => t.name).sort(),
      );
      const forbidden = [
        ...NON_ITEM_MARKERS,
        left.name,
        '%PDF',
        'PNG',
        pdf.toString('base64').slice(0, 40),
        png.toString('base64').slice(0, 40),
      ];
      for (const q of seen.requests) {
        if (q.body === null) continue;
        for (const f of forbidden) expect(q.body, `${q.method} ${q.url}`).not.toContain(f);
      }
      // The OCR worker has its own CSP with WebAssembly; the app's has none.
      expect(seen.ocrCsp.length).toBeGreaterThan(0);
      expect(seen.ocrCsp.every((c) => c.includes("'wasm-unsafe-eval'"))).toBe(true);
      // Nothing of the file is kept in web storage.
      const stored = await a.evaluate(() =>
        JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
      );
      for (const f of [left.name, ticked[0]?.name ?? '', '999999990'])
        expect(stored).not.toContain(f);
      expect(errors).toEqual([]);
    } finally {
      // The store is household-shared and the run's DB is long-lived: archive it.
      const list = await ctxA.request.get('/api/stores').catch(() => null);
      const { stores = [] } = list?.ok()
        ? ((await list.json()) as { stores?: { id: string; name: string }[] })
        : {};
      for (const s of stores.filter((x) => x.name === STORE)) {
        await ctxA.request
          .delete(`/api/stores/${s.id}`, { headers: { origin: baseURL ?? '' } })
          .catch(() => undefined);
      }
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('keyboard only: pick, read, discard', async ({ browser }) => {
    // Reading the PDF alone may take up to 30 s on a loaded CI runner.
    test.setTimeout(90_000);
    const ctxA = await browser.newContext({ storageState: STATE.a });
    try {
      const a = await ctxA.newPage();
      await a.goto('/compras/talao');
      const pdf = buildPdf(receiptRows([{ name: 'ZZREC TECLADO', price: '1,00' }], '01-01-2026'));
      await expect(a.locator('h1')).toHaveText(r.title);
      await a.waitForLoadState('networkidle');
      const input = a.getByLabel(r.pick);
      // Space on the focused picker opens the chooser; a press that lands mid-render is retried.
      let chooser: FileChooser | undefined;
      await expect(async () => {
        await input.focus();
        const next = a.waitForEvent('filechooser', { timeout: 2000 });
        await a.keyboard.press('Space');
        chooser = await next;
      }).toPass({ timeout: 15_000 });
      await chooser?.setFiles({ name: 'talao.pdf', mimeType: 'application/pdf', buffer: pdf });
      await expect(a.getByRole('heading', { name: r.review })).toBeFocused({ timeout: 30_000 });
      const discard = a.getByRole('button', { name: r.discard });
      for (
        let i = 0;
        i < 40 && !(await discard.evaluate((el) => el === document.activeElement));
        i++
      )
        await a.keyboard.press('Tab');
      await expect(discard).toBeFocused();
      await a.keyboard.press('Enter');
      await expect(a.getByText(r.discarded)).toBeVisible();
    } finally {
      await ctxA.close();
    }
  });
});
