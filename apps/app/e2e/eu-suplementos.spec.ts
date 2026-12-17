import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Eu → Suplementos and the Hoje card (spec 025g). A adds an item, ticks it on Hoje, reloads and
// clears it, then deletes it; B (second context) never sees A's item. Synthetic names only.
// One journey per server run: the projects share A's data, so parallel runs would race on the
// same item (one clears or deletes what another just ticked).
test.skip(EXTERNAL, 'needs the stored synthetic sessions and writes state');

const s = ptPT.screens.supplements;

test.describe('A', () => {
  test.use({ storageState: STATE.a });

  test('add, tomei on Hoje, reload, clear, delete; B sees nothing', async ({
    page,
    errors,
    browser,
    baseURL,
    extraHTTPHeaders,
  }, info) => {
    test.skip(info.project.name !== 'mobile-360', 'one journey per server run');
    // A unique name, so a CI retry never meets a leftover item from the failed attempt.
    const NAME = `Suplemento E2E ${Math.random().toString(36).slice(2, 8)}`;
    await page.goto('/eu/suplementos');
    await expect(page.getByRole('heading', { level: 1, name: s.title })).toBeVisible();
    await page.getByRole('button', { name: s.add }).click();
    await page.getByLabel(s.form.name).fill(NAME);
    await page.getByRole('button', { name: s.form.save }).click();
    const outside = page.getByRole('region', { name: s.sections.outside });
    await expect(outside.getByText(NAME)).toBeVisible();
    await expectNoAxeViolations(page);

    // A self "Ferro" gets the general review note (025i1): info tone, axe clean, then removed.
    const IRON = `Ferro ${Math.random().toString(36).slice(2, 8)}`;
    await page.getByRole('button', { name: s.add }).click();
    await page.getByLabel(s.form.name).fill(IRON);
    await page.getByRole('button', { name: s.form.save }).click();
    const ironRow = outside.getByRole('listitem').filter({ hasText: IRON });
    await expect(ironRow.getByText(s.review.category)).toBeVisible();
    await expect(ironRow.getByText(`Tipo: ${s.review.categories.iron}`)).toBeVisible();
    await expect(outside.getByRole('status')).toHaveCount(0);
    await expectNoAxeViolations(page);
    await ironRow.getByRole('button', { name: s.deleteNamed.replace('{name}', IRON) }).click();
    await page.getByRole('button', { name: s.deleteDialog.confirm }).click();
    await expect(ironRow).toHaveCount(0);

    await page.goto('/hoje');
    const card = page.getByRole('region', { name: s.today.title });
    const taken = card.getByRole('button', {
      name: s.today.takenFor.replace('{name}', NAME),
      exact: true,
    });
    expect((await taken.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await taken.click();
    await expect(taken).toHaveAttribute('aria-pressed', 'true');
    await expectNoAxeViolations(page);

    await page.reload();
    const again = page
      .getByRole('region', { name: s.today.title })
      .getByRole('button', { name: s.today.takenFor.replace('{name}', NAME), exact: true });
    await expect(again).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );

    // B: no card, no list entry, and A's id answers 404 on B's log route.
    const list = await page.request.get('/api/me/supplements');
    const id = ((await list.json()) as { items: { id: string; name: string }[] }).items.find(
      (i) => i.name === NAME,
    )?.id;
    expect(id).toBeTruthy();
    const ctxB = await browser.newContext({
      storageState: STATE.b,
      ...(baseURL ? { baseURL } : {}),
      ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
    });
    try {
      const b = await ctxB.newPage();
      await b.goto('/hoje');
      await expect(b.getByRole('region', { name: s.today.title })).toHaveCount(0);
      await b.goto('/eu/suplementos');
      await expect(b.getByText(NAME)).toHaveCount(0);
      const res = await ctxB.request.put(`/api/me/supplements/${id ?? ''}/log/2026-01-01`, {
        headers: { origin: baseURL ?? '' },
        data: { status: 'taken' },
      });
      expect(res.status()).toBe(404);
    } finally {
      await ctxB.close();
    }

    await again.click();
    await expect(again).toHaveAttribute('aria-pressed', 'false');

    await page.goto('/eu/suplementos');
    // Exact names: the trigger reads "Apagar <name>", so a substring match on the dialog's
    // "Apagar suplemento" would also hit every "Suplemento E2E …" trigger left on the shared server.
    await page
      .getByRole('button', { name: s.deleteNamed.replace('{name}', NAME), exact: true })
      .click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: s.deleteDialog.confirm, exact: true })
      .click();
    await expect(page.getByText(NAME)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
