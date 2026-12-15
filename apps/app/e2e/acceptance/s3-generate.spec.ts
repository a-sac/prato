import type { APIRequestContext } from '@playwright/test';
import { ptPT } from '../../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from '../fixtures.ts';
import { connectClaude } from '../mcp.ts';
import {
  PLAN_DRAFT,
  addDays,
  generateNextWeek,
  nextMonday,
  personContext,
  recipeContent,
  unique,
} from './support.ts';

// S3 (PRD §5, spec 066b): 12 known recipes -> "Gerar semana". At least 70% of the shared cells
// are known recipes, a shared dinner carries A's and B's own portions, a lunch-box day shows
// "Marmita", and A (with an active plan) sees plan-fit badges that B never sees. Local only: it
// writes synthetic recipes, context and a generated week. It restores the recipes, B's portion and
// Tuesday's attendance. It deliberately leaves A's activated plan and the generated week in place:
// S4 and S5 run against them as a chain (the week's cells may point at deleted recipes afterwards).
test.skip(EXTERNAL, 'needs the synthetic API and writes the household data');

const w = ptPT.screens.week;

interface Cell {
  key: string;
  kind: string;
  meal: string;
  date: string;
  recipeId: string | null;
  why: string[];
  eaters: string[];
}
interface ApiWeek {
  rev: number;
  members: { id: string; isSelf: boolean }[];
  meals: Cell[];
  mine: {
    fits: Record<string, string>;
    servings?: { mealKey: string; scale: number; memberId: string }[];
  };
}

const weekOf = async (request: APIRequestContext, start: string): Promise<ApiWeek> =>
  ((await (await request.get(`/api/weeks/${start}`)).json()) as { week: ApiWeek }).week;

test('12 known recipes become a week: known dishes, own portions, Marmita, plan fit for A only', async ({
  browser,
  playwright,
  baseURL,
  extraHTTPHeaders,
}) => {
  const run = unique();
  const headers = { origin: baseURL ?? '' };
  const claudeA = await connectClaude({
    browser,
    playwright,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.a,
  });
  const ctxA = await personContext({
    browser,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.a,
    viewport: { width: 360, height: 640 },
  });
  const ctxB = await personContext({
    browser,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.b,
    viewport: { width: 360, height: 640 },
  });
  const start = nextMonday();
  const tuesday = addDays(start, 1);
  const created: string[] = [];
  let selfId = '';
  let originalPortion: { scale: number } | null = null;
  try {
    // Seed: 12 household recipes (two can go in a lunch box), A's portion and an active plan.
    for (let i = 0; i < 12; i++) {
      const tags = i < 2 ? ['rice', 'packable'] : ['rice'];
      const res = await ctxA.request.post('/api/recipes', {
        headers,
        data: { content: recipeContent(`Prato S3 ${run} ${String(i)}`, tags) },
      });
      expect(res.status()).toBe(201);
      created.push(((await res.json()) as { id: string }).id);
    }
    // B has no plan, so B's usual portion applies; with an active plan A's portions follow the plan.
    const before = (await (await ctxB.request.get('/api/me/portion')).json()) as {
      portion: { scale: number };
    };
    originalPortion = before.portion;
    const portion = await ctxB.request.patch('/api/me/portion', { headers, data: { scale: 1.5 } });
    expect(portion.status()).toBe(200);
    expect(
      (await claudeA.call('plan_rules', { action: 'save_draft', draft: PLAN_DRAFT })).json,
    ).toMatchObject({ ok: true });
    const plan = (await (await ctxA.request.get('/api/me/plan')).json()) as {
      draft: { version: number; rev: string };
    };
    const activated = await ctxA.request.post('/api/me/plan/draft/activate', {
      headers,
      data: { version: plan.draft.version, rev: plan.draft.rev },
    });
    expect(activated.status()).toBe(200);

    // A has a lunch box on Tuesday.
    const roster = (await (await ctxA.request.get('/api/household')).json()) as {
      members: { id: string; isSelf: boolean }[];
    };
    selfId = roster.members.find((m) => m.isSelf)?.id ?? '';
    expect(selfId).not.toBe('');
    const ops = await ctxA.request.post('/api/household/context/ops', {
      headers,
      data: {
        ops: [
          {
            op: 'setAttendance',
            memberId: selfId,
            from: tuesday,
            meals: ['lunch'],
            value: 'lunchbox',
          },
        ],
      },
    });
    expect(ops.status()).toBe(200);

    // "Gerar semana" in the app, as A.
    const page = await ctxA.newPage();
    await generateNextWeek(page);
    await expect(page.getByText(/: Marmita$/).first()).toBeVisible();
    await expect(page.getByText(w.lunchboxYou)).toBeVisible();
    // The synthetic recipes have no linked foods, so the fit is "unverified" (never a false pass).
    await expect(page.getByText(w.badges.unverified, { exact: true }).first()).toBeVisible();
    await page.locator('nav.fixed, div.sticky').evaluateAll((els) => {
      for (const el of els) (el as HTMLElement).style.position = 'static';
    });
    await expectNoAxeViolations(page);

    // At least 70% of the shared cells are known household recipes: counted against the household's
    // full recipe set as the planner sees it (whatever else the seed holds), not only this run's.
    const household = (await (await ctxA.request.get('/api/recipes')).json()) as {
      items: { id: string }[];
    };
    const knownIds = new Set(household.items.map((r) => r.id));
    for (const id of created) expect(knownIds.has(id)).toBe(true);
    const a = await weekOf(ctxA.request, start);
    const shared = a.meals.filter((m) => m.kind === 'shared' && m.recipeId !== null);
    expect(shared.length).toBeGreaterThan(0);
    const known = shared.filter((m) => m.why.includes('known') && knownIds.has(m.recipeId ?? ''));
    expect(known.length / shared.length).toBeGreaterThanOrEqual(0.7);

    // Own portions: the same shared dinner carries the plan's portion for A (1) and B's usual 1.5 for B.
    const dinner = shared.find((m) => m.meal === 'dinner');
    expect(dinner).toBeDefined();
    const b = await weekOf(ctxB.request, start);
    const scaleOf = (week: ApiWeek) =>
      week.mine.servings?.find((s) => s.mealKey === dinner?.key)?.scale;
    expect(scaleOf(a)).toBe(1);
    expect(scaleOf(b)).toBe(1.5);

    // The lunch-box day: one lunch-box cell for A, shown to B as A's box without a dish.
    const box = a.meals.find((m) => m.kind === 'lunchbox' && m.date === tuesday);
    expect(box?.eaters).toEqual([selfId]);

    // Plan fit: shown to A, absent for B (API and screen).
    expect(Object.keys(a.mine.fits).length).toBeGreaterThan(0);
    expect(b.mine.fits).toEqual({});
    const pageB = await ctxB.newPage();
    await pageB.goto('/semana');
    await pageB.getByRole('button', { name: w.nextWeek }).click();
    await expect(pageB.getByText(w.proposal, { exact: true })).toBeVisible();
    await expect(pageB.getByText(/: Marmita$/).first()).toBeVisible();
    for (const label of [w.badges.within, w.badges.outside, w.badges.unverified]) {
      await expect(pageB.getByText(label, { exact: true })).toHaveCount(0);
    }
    await pageB.locator('nav.fixed, div.sticky').evaluateAll((els) => {
      for (const el of els) (el as HTMLElement).style.position = 'static';
    });
    await expectNoAxeViolations(pageB);
  } finally {
    for (const id of created) await ctxA.request.delete(`/api/recipes/${id}`, { headers });
    if (originalPortion !== null) {
      await ctxB.request.patch('/api/me/portion', { headers, data: originalPortion });
    }
    if (selfId !== '') {
      await ctxA.request.post('/api/household/context/ops', {
        headers,
        data: {
          ops: [
            { op: 'setAttendance', memberId: selfId, from: tuesday, meals: ['lunch'], value: null },
          ],
        },
      });
    }
    await ctxA.close();
    await ctxB.close();
    await claudeA.dispose();
  }
});

// Partially met (#184): the planner has no recipe bank until 028 (`poolOf` passes `bank: []`), so a generated
// week holds only known household recipes and never the 1-3 new ones with steps.
test.fixme('1 to 3 shared cells are new recipes from the bank, each with steps (028)', () => {
  // Seed the bank copies, generate, expect `why` to include 'new' on 1-3 shared cells and the
  // recipe to open with steps.
});
