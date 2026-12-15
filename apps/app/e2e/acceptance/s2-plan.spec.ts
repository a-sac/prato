import { ptPT } from '../../src/i18n/pt-PT.ts';
import {
  EXTERNAL,
  STATE,
  collectErrors,
  expect,
  expectNoAxeViolations,
  test,
} from '../fixtures.ts';
import { connectClaude } from '../mcp.ts';
import { PLAN_DRAFT, personContext, unique } from './support.ts';

// S2 (PRD §5, spec 066a): A's Claude saves a synthetic plan with `plan_rules save_draft`; A reviews
// the diff in Plano and activates it; A edits one slot, which opens a new version; B sees none of
// it. Local only: it registers OAuth clients and writes A's synthetic plan.
test.skip(EXTERNAL, 'needs the synthetic API; never registers clients on a deployment');

const p = ptPT.screens.plan;

interface Version {
  version: number;
  rev: string;
  content: { notes?: string; groups: { equivalents: { grams: number }[] }[] };
}
interface PlanState {
  active: Version | null;
  draft: Version | null;
}

// Tracked in https://github.com/a-sac/prato/issues/180: no slot editor screen and no meal flag yet.
test.fixme('A edits one slot; Semana and Hoje flag the meals that no longer fit (025d)', () => {
  // 1. In the Plano editor, open a slot and change its exchanges (new draft, version + 1).
  // 2. Activate the draft.
  // 3. Expect Semana and Hoje to flag the meals that no longer fit the new slot.
});

test('A saves, reviews, activates and edits a plan; B sees nothing', async ({
  browser,
  playwright,
  baseURL,
  extraHTTPHeaders,
  errors,
}) => {
  const note = `§A-s2-${unique()}`;
  const claudeA = await connectClaude({
    browser,
    playwright,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.a,
  });
  const claudeB = await connectClaude({
    browser,
    playwright,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.b,
  });
  const ctxA = await personContext({
    browser,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.a,
    viewport: { width: 360, height: 640 },
  });
  const ctxB = await personContext({ browser, baseURL, extraHTTPHeaders, storageState: STATE.b });
  const plan = async (): Promise<PlanState> =>
    (await (await ctxA.request.get('/api/me/plan')).json()) as PlanState;
  try {
    // 1. A's Claude saves the draft; only a draft, activation is app-only.
    const saved = await claudeA.call('plan_rules', {
      action: 'save_draft',
      draft: { ...PLAN_DRAFT, notes: note },
    });
    expect(saved.json).toMatchObject({ ok: true });
    const draftVersion = (saved.json as { draft: { version: number } }).draft.version;
    expect((await plan()).draft?.version).toBe(draftVersion);

    // 2. A reviews the diff in Plano and activates.
    const page = await ctxA.newPage();
    collectErrors(page, errors);
    await page.goto('/eu/plano');
    await expect(page.getByRole('heading', { level: 1, name: p.title })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: p.draft.title })).toBeVisible();
    await expect(
      page
        .getByRole('heading', { level: 2, name: p.diff.titleFirst })
        .or(page.getByRole('heading', { level: 2, name: p.diff.titleChange })),
    ).toBeVisible();
    await expect(page.getByText(note)).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole('button', { name: p.activate.action }).click();
    const status = page.getByRole('main').getByRole('status');
    await expect(status).toContainText(p.activate.done.split('{date}')[0] ?? '');
    await expect(page.getByRole('heading', { level: 2, name: p.activeTitle })).toBeVisible();
    const afterActivate = await plan();
    expect(afterActivate.draft).toBeNull();
    expect(afterActivate.active?.version).toBe(draftVersion);
    expect(afterActivate.active?.content.notes).toBe(note);

    // 3. A edits the plan in the Plano editor UI (023): a new draft, one version up, carries the
    // change. The editor has no slot screen yet, so the edit is a group item, reached by its link.
    await page.getByRole('link', { name: 'Cereais' }).click();
    await expect(page.getByRole('heading', { level: 1, name: p.editor.group.title })).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByLabel(p.editor.group.grams).first().fill('130');
    await page.getByRole('button', { name: p.editor.save }).click();
    await expect(page.getByRole('main').getByRole('status')).toContainText(p.editor.saved);
    await expectNoAxeViolations(page);
    const afterEdit = await plan();
    expect(afterEdit.active?.version).toBe(draftVersion);
    expect(afterEdit.draft?.version).toBe(draftVersion + 1);
    expect(afterEdit.draft?.content.groups[0]?.equivalents[0]?.grams).toBe(130);
    const digest = await claudeA.call('context');
    expect(digest.json).toMatchObject({
      plan: { active: { version: draftVersion }, draft: { version: draftVersion + 1 } },
    });
    await page.goto('/eu/plano');
    await expect(page.getByRole('heading', { level: 2, name: p.draft.title })).toBeVisible();
    await expectNoAxeViolations(page);

    // 4. B sees none of it: screen, API and tools.
    const b = await ctxB.newPage();
    collectErrors(b, errors);
    await b.goto('/eu/plano');
    await expect(b.getByText(p.empty.title)).toBeVisible();
    await expect(b.getByText(note)).toHaveCount(0);
    const bPlan = (await (await ctxB.request.get('/api/me/plan')).json()) as PlanState;
    expect(bPlan).toMatchObject({ active: null, draft: null });
    for (const args of [{ action: 'get', detail: 'full' }, { action: 'get' }]) {
      const reply = await claudeB.call('plan_rules', args);
      expect(reply.json).toMatchObject({ active: null, draft: null });
      expect(reply.text).not.toContain('§A-');
    }
    expect((await claudeB.call('context')).json).toMatchObject({
      plan: { active: null, draft: null },
    });
    expect(errors).toEqual([]);
  } finally {
    await ctxA.close();
    await ctxB.close();
    await claudeA.dispose();
    await claudeB.dispose();
  }
});
