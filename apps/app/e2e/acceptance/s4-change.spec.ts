import type { APIRequestContext, Page } from '@playwright/test';
import { ptPT } from '../../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from '../fixtures.ts';
import {
  addDays,
  generateNextWeek,
  nextMonday,
  personContext,
  recipeContent,
  unique,
} from './support.ts';

// S4 (PRD §5, spec 066b): Thursday dinner out and a quick Friday show in Semana. Local only.
// Until the `plan` (035c/d) and `shopping` (043) tools and the list generation (042c) exist, the
// two changes go through the household context ops the tools will wrap (the same writes the
// Rotina screen makes); the tool calls and the Compras list diff are the fixmes below.
test.skip(EXTERNAL, 'needs the synthetic API and writes the household data');

const w = ptPT.screens.week;

interface Cell {
  key: string;
  kind: string;
  meal: string;
  date: string;
  minutes: number;
  recipeId: string | null;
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
  baseURL,
  extraHTTPHeaders,
}) => {
  const run = unique();
  const headers = { origin: baseURL ?? '' };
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
    // Every Friday dish is one of the three quick recipes, within the 20 minutes; other days are not
    // limited (the planner places slow dishes there).
    for (const c of friday2) {
      expect(quickIds, c.key).toContain(c.recipeId);
      expect(c.minutes, c.key).toBeLessThanOrEqual(20);
    }
    expect(
      after.some((c) => c.date !== friday && c.recipeId !== null && !quickIds.includes(c.recipeId)),
    ).toBe(true);

    // Semana shows both: Thursday's chip says "Fora" for A, and Friday has a quick dish.
    await expect(page.getByText(`Pessoa A: ${w.attendance.out}`).first()).toBeVisible();
    // The quick dish must be inside Friday's day card, not elsewhere in the week.
    const quickDish = new RegExp(`^Prato S4 ${run} [0-2]$`);
    const fridaySection = (p: Page) => p.locator(`section[aria-labelledby="dia-${friday}"]`);
    await expect(fridaySection(page).getByText(quickDish).first()).toBeVisible();
    await page.locator('nav.fixed, div.sticky').evaluateAll((els) => {
      for (const el of els) (el as HTMLElement).style.position = 'static';
    });
    await expectNoAxeViolations(page);

    // B sees the same two changes.
    const pageB = await ctxB.newPage();
    await pageB.goto('/semana');
    await pageB.getByRole('button', { name: w.nextWeek }).click();
    await expect(pageB.getByText(`Pessoa A: ${w.attendance.out}`).first()).toBeVisible();
    await expect(fridaySection(pageB).getByText(quickDish).first()).toBeVisible();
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
  }
});

// Tracked in https://github.com/a-sac/prato/issues/185 (docs/backlog.md: 035c/035d `plan`, 043 `shopping`, 042c list generation): A's Claude
// makes the same two changes through `context`, `plan set_attendance`, `plan patch` and `shopping
// get`, and Compras shows the list diff.
test.fixme("A's Claude makes both changes through the tools; Compras shows the list diff", () => {
  // 1. connectClaude(A); `context` -> `plan set_attendance` (Thursday dinner out) -> `plan patch`
  //    (quick Friday) -> `shopping get`.
  // 2. Semana shows both changes; Compras shows the list diff (added and removed items).
});
