import { ptPT } from '../src/i18n/pt-PT.ts';
import type { APIRequestContext } from '@playwright/test';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';

// Plano alimentar: review, activate and discard a draft (spec 023d). The draft is seeded through
// the app's own edit route (a synthetic note), like the person's first typed edit would. Local
// harness only, on `mobile-360` (it shares one synthetic person across projects).
test.skip(EXTERNAL, 'needs the stored synthetic sessions');

const p = ptPT.screens.plan;
const MARKER = `e2e-nota-${Math.random().toString(36).slice(2, 10)}`;

interface Version {
  version: number;
  rev: string;
}

async function current(request: APIRequestContext): Promise<{ draft: Version | null }> {
  return (await (await request.get('/api/me/plan')).json()) as { draft: Version | null };
}

/** Leaves the person with no open draft, then seeds a fresh one carrying `notes`. */
async function seedDraft(request: APIRequestContext, origin: string, notes: string) {
  const headers = { origin };
  const open = (await current(request)).draft;
  if (open) {
    const gone = await request.post('/api/me/plan/draft/discard', {
      headers,
      data: { version: open.version, rev: open.rev },
    });
    expect(gone.status()).toBe(204);
  }
  const res = await request.post('/api/me/plan/draft/edits', {
    headers,
    data: { expect: null, edit: { kind: 'general', tolerancePct: null, notes } },
  });
  expect(res.status()).toBe(200);
}

test.describe('Plano alimentar: ativar e descartar', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 400, 'mobile-360 only');

  test('A reviews and activates a draft; B sees nothing', async ({ browser, baseURL }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    const ctxB = await browser.newContext({ storageState: STATE.b });
    try {
      const a = await ctxA.newPage();
      await seedDraft(a.request, baseURL ?? '', MARKER);
      await a.goto('/eu/plano');
      await expect(a.locator('h1')).toHaveText(p.title);
      await expect(a.getByRole('heading', { level: 2, name: p.draft.title })).toBeVisible();
      await expect(a.getByText(MARKER)).toBeVisible();
      await expectNoAxeViolations(a);
      await a.getByRole('button', { name: p.activate.action }).click();
      const status = a.getByRole('main').getByRole('status');
      await expect(status).toContainText(p.activate.done.split('{date}')[0] ?? '');
      await expect(status).toBeFocused();
      await expect(a.getByRole('heading', { level: 2, name: p.activeTitle })).toBeVisible();
      await expect(a.getByText(MARKER)).toBeVisible();
      await expect(a.getByRole('heading', { name: p.draft.title })).toHaveCount(0);

      const b = await ctxB.newPage();
      await b.goto('/eu/plano');
      await expect(b.getByText(p.empty.title)).toBeVisible();
      await expect(b.getByText(MARKER)).toHaveCount(0);
      await expectNoAxeViolations(b);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('A discards a draft; the plan in force stays', async ({ browser, baseURL }) => {
    const ctxA = await browser.newContext({ storageState: STATE.a });
    try {
      const a = await ctxA.newPage();
      const other = `${MARKER}-descartado`;
      await seedDraft(a.request, baseURL ?? '', other);
      await a.goto('/eu/plano');
      await expect(a.getByText(other)).toBeVisible();
      await a.getByRole('button', { name: p.discard.trigger }).click();
      const dialog = a.getByRole('alertdialog');
      await expect(dialog).toContainText(p.discard.title);
      await expect(dialog.getByRole('button', { name: p.discard.cancel })).toBeFocused();
      await expectNoAxeViolations(a);
      await dialog.getByRole('button', { name: p.discard.confirm }).click();
      const status = a.getByRole('main').getByRole('status');
      await expect(status).toContainText(p.discard.done);
      await expect(status).toBeFocused();
      await expect(a.getByText(other)).toHaveCount(0);
      expect((await current(a.request)).draft).toBeNull();
    } finally {
      await ctxA.close();
    }
  });
});
