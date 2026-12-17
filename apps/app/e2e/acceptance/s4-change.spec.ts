import type { APIRequestContext, Page } from '@playwright/test';
import { ptPT } from '../../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from '../fixtures.ts';
import { connectClaude } from '../mcp.ts';
import {
  addDays,
  generateNextWeek,
  nextMonday,
  personContext,
  recipeContent,
  unique,
} from './support.ts';

// S4 (PRD §5, spec 066b): Thursday dinner out and a quick Friday show in Semana. Local only.
// A's Claude connects over OAuth + PKCE and uses the tool actions that exist today (`context`,
// `recipes search`) to read the household and its dishes. Until the `plan` (035c/d) and `shopping`
// (043) tools and the list generation (042c) exist, the two changes themselves go through the
// household context ops the tools will wrap (the same writes the Rotina screen makes); the `plan`
// calls and the Compras list diff are the fixme below (#189).
test.skip(EXTERNAL, 'needs the synthetic API and writes the household data');

const w = ptPT.screens.week;

interface Cell {
  key: string;
  kind: string;
  meal: string;
  date: string;
  minutes: number;
  recipeId: string | null;
  leftoverOf?: string | null;
  why: string[];
  eaters: string[];
}
const cellsOf = async (request: APIRequestContext, start: string): Promise<Cell[]> =>
  (
    (await (await request.get(`/api/weeks/${start}`)).json()) as {
      week: { meals: Cell[] };
    }
  ).week.meals;

test('A sets Thursday dinner out and asks for a quick Friday; Semana shows both', async ({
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
  const thursday = addDays(start, 3);
  const friday = addDays(start, 4);
  const created: string[] = [];
  let selfId = '';
  let memberIds: string[] = [];
  try {
    for (let i = 0; i < 6; i++) {
      // Three quick dishes (15 min) for a short Friday and three slower ones (45 min) for the rest.
      const minutes = i < 3 ? 15 : 45;
      const res = await ctxA.request.post('/api/recipes', {
        headers,
        data: { content: recipeContent(`Prato S4 ${run} ${String(i)}`, ['rice'], minutes) },
      });
      expect(res.status()).toBe(201);
      created.push(((await res.json()) as { id: string }).id);
    }
    const household = (await (await ctxA.request.get('/api/household')).json()) as {
      members: { id: string; isSelf: boolean }[];
    };
    selfId = household.members.find((m) => m.isSelf)?.id ?? '';
    memberIds = household.members.map((m) => m.id);
    expect(selfId).not.toBe('');

    // A's Claude reads the household through the tools that exist today: the `context` digest
    // names A and the housemate, and `recipes search` finds this run's dishes.
    const digest = (await claudeA.call('context')).json as {
      v: number;
      me: { name: string };
      household: { others: string[] };
    };
    expect(digest.v).toBe(1);
    expect(digest.me.name).not.toBe('');
    expect(digest.household.others.length).toBeGreaterThan(0);
    const found = (await claudeA.call('recipes', { action: 'search', query: `Prato S4 ${run}` }))
      .json as { total: number };
    expect(found.total).toBe(6);

    // Baseline week, then the two changes, then the week again.
    const page = await ctxA.newPage();
    await generateNextWeek(page);
    const before = await cellsOf(ctxA.request, start);
    const eaters = (date: string, meal: string) => (cs: Cell[]) =>
      cs.filter((c) => c.date === date && c.meal === meal).flatMap((c) => c.eaters);
    expect(eaters(thursday, 'dinner')(before)).toContain(selfId);

    const ops = await ctxA.request.post('/api/household/context/ops', {
      headers,
      data: {
        ops: [
          {
            op: 'setAttendance',
            memberId: selfId,
            from: thursday,
            meals: ['dinner'],
            value: 'out',
          },
          // A quick Friday: nobody has more than 20 minutes to cook.
          ...memberIds.map((memberId) => ({
            op: 'setBusy',
            memberId,
            date: friday,
            minutes: 20,
          })),
        ],
      },
    });
    expect(ops.status()).toBe(200);

    // The week now disagrees with the household's routine (drift); "Gerar de novo" applies it.
    await generateNextWeek(page);
    const after = await cellsOf(ctxA.request, start);
    expect(eaters(thursday, 'dinner')(after)).not.toContain(selfId);
    const quickIds = created.slice(0, 3);
    const friday2 = after.filter((c) => c.date === friday && c.recipeId !== null);
    expect(friday2.length).toBeGreaterThan(0);
    // Every Friday meal fits the 20 minutes: either one of the three quick recipes cooked fresh, or
    // leftovers reheated from an earlier cook of the same dish (032c; busy meals may get leftovers,
    // spec 032 open question 3). Since 027f the planner may also place up to 2 "Ideias de receitas"
    // (bank:) dishes in shared cells, which are quick too but are not among this run's recipes.
    // Other days are not limited (the planner places slow dishes there).
    const isBank = (id: string | null) => id?.startsWith('bank:') === true;
    const fridayHouse = friday2.filter((c) => !isBank(c.recipeId));
    for (const c of friday2) {
      expect(c.minutes, c.key).toBeLessThanOrEqual(20);
      const leftoverOf = c.leftoverOf ?? null;
      if (leftoverOf === null) {
        if (!isBank(c.recipeId)) expect(quickIds, c.key).toContain(c.recipeId);
      } else {
        const source = after.find((s) => s.key === leftoverOf);
        expect(source?.recipeId, c.key).toBe(c.recipeId);
        // A same-day source is itself a fresh Friday meal, so it is checked as quick above.
        expect(source !== undefined && source.date <= friday, c.key).toBe(true);
      }
    }
    // The name Semana must show inside Friday's card (a reheated dish may come from any recipe);
    // a shared household cell, so B sees it too.
    const fridayCell = fridayHouse.find((c) => c.kind === 'shared') ?? fridayHouse[0];
    const fridayDish =
      fridayCell === undefined
        ? null
        : (
            (await (
              await ctxA.request.get(`/api/recipes/${fridayCell.recipeId ?? ''}`)
            ).json()) as { recipe: { content: { name: string } } }
          ).recipe.content.name;
    expect(
      after.some((c) => c.date !== friday && c.recipeId !== null && !quickIds.includes(c.recipeId)),
    ).toBe(true);

    // Semana shows both: Thursday's chip says "Fora" for A, and Friday has its quick (or reheated)
    // dish inside Friday's day card, not elsewhere in the week.
    await expect(page.getByText(`Pessoa A: ${w.attendance.out}`).first()).toBeVisible();
    const fridaySection = (p: Page) => p.locator(`section[aria-labelledby="dia-${friday}"]`);
    if (fridayDish !== null)
      await expect(
        fridaySection(page).getByText(fridayDish, { exact: true }).first(),
      ).toBeVisible();
    await page.locator('nav.fixed, div.sticky').evaluateAll((els) => {
      for (const el of els) (el as HTMLElement).style.position = 'static';
    });
    await expectNoAxeViolations(page);

    // B sees the same two changes.
    const pageB = await ctxB.newPage();
    await pageB.goto('/semana');
    await pageB.getByRole('button', { name: w.nextWeek }).click();
    await expect(pageB.getByText(`Pessoa A: ${w.attendance.out}`).first()).toBeVisible();
    if (fridayDish !== null)
      await expect(
        fridaySection(pageB).getByText(fridayDish, { exact: true }).first(),
      ).toBeVisible();
  } finally {
    if (selfId !== '') {
      await ctxA.request.post('/api/household/context/ops', {
        headers,
        data: {
          ops: [
            {
              op: 'setAttendance',
              memberId: selfId,
              from: thursday,
              meals: ['dinner'],
              value: null,
            },
            ...memberIds.map((memberId) => ({
              op: 'setBusy',
              memberId,
              date: friday,
              minutes: null,
            })),
          ],
        },
      });
    }
    for (const id of created) await ctxA.request.delete(`/api/recipes/${id}`, { headers });
    await ctxA.close();
    await ctxB.close();
    await claudeA.dispose();
  }
});

// Partially met (#185, #189; docs/backlog.md 035c/035d `plan`, 043 `shopping`, 042c list generation):
// A's Claude makes the same two changes through `plan set_attendance` and `plan patch`, and Compras
// shows the list diff. The `context` and `recipes` calls are exercised in the test above.
test.fixme("A's Claude makes both changes through the tools; Compras shows the list diff", () => {
  // 1. connectClaude(A); `plan set_attendance` (Thursday dinner out) -> `plan patch` (quick
  //    Friday) -> `shopping get`.
  // 2. Semana shows both changes; Compras shows the list diff (added and removed items).
});
