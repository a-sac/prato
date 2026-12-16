import type { APIRequestContext } from '@playwright/test';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from '../fixtures.ts';
import { connectClaude, type ClaudeSession, type ToolReply } from '../mcp.ts';
import { PLAN_DRAFT, personContext, unique } from './support.ts';

// S1 (PRD §5, spec 066a): A and B each connect through real OAuth. Everything A's Claude plants
// (plan, supplement, log, measurement) stays out of every B tool response and every B screen, also
// when A shares every category (peer-shared views are permissions, not A's data to B's Claude).
// Local only: it registers OAuth clients and writes A's synthetic data.
test.skip(EXTERNAL, 'needs the synthetic API; never registers clients on a deployment');

const SWITCHES_ON = {
  personalMeals: true,
  portions: true,
  plan: true,
  goals: true,
  logs: true,
  supplements: true,
  training: true,
  measurements: 'full',
};

/** B's tools: the five of the spec that exist today, in brief and full. */
const B_CALLS: [string, Record<string, unknown>][] = [
  ['context', {}],
  ['context', { detail: 'full' }],
  ['plan_rules', { action: 'get' }],
  ['plan_rules', { action: 'get', detail: 'full' }],
  ['body', { action: 'status' }],
  ['body', { action: 'status', detail: 'full' }],
];

test('A plants sentinels; B sees none of them in tools or screens', async ({
  browser,
  playwright,
  baseURL,
  extraHTTPHeaders,
}, info) => {
  const s = unique();
  const planNote = `§A-plano-${s}`;
  const supplement = `§A-suplemento-${s}`;
  // A body weight no other fixture uses; a screen shows it as 87,3 and a tool as 87.3.
  const weight = /87[.,]3\b/;
  const leaks = (text: string) => text.includes('§A-') || weight.test(text);

  const connect = (storageState: string) =>
    connectClaude({ browser, playwright, baseURL, extraHTTPHeaders, storageState });
  const claudeA = await connect(STATE.a);
  const claudeB = await connect(STATE.b);
  const ctxA = await personContext({ browser, baseURL, extraHTTPHeaders, storageState: STATE.a });
  const ctxB = await personContext({
    browser,
    baseURL,
    extraHTTPHeaders,
    storageState: STATE.b,
    viewport: { width: 360, height: 640 },
  });
  const restore = await sharingOf(ctxA.request);
  try {
    // A's Claude plants the sentinels through the tools; the plant itself must land.
    const saved = await claudeA.call('plan_rules', {
      action: 'save_draft',
      draft: { ...PLAN_DRAFT, notes: planNote },
    });
    expect(saved.json).toMatchObject({ ok: true });
    const logged = await claudeA.call('log', {
      action: 'supplement',
      name: supplement,
      create: true,
      status: 'taken',
    });
    expect(logged.json).toMatchObject({ ok: true });
    const measured = await claudeA.call('body', { action: 'measure', weightKg: 87.3 });
    expect(measured.json).toMatchObject({ ok: true });
    const own = await claudeA.call('plan_rules', { action: 'get', detail: 'full' });
    expect(own.text).toContain(planNote);

    // Switches off (the defaults): none of B's tool responses holds a sentinel.
    for (const reply of await callAll(claudeB)) expect(leaks(reply.text), reply.text).toBe(false);
    const probe = await claudeB.call('log', { action: 'supplement', name: supplement });
    expect(probe.isError).toBe(true);
    expect(probe.json).toMatchObject({ ok: false, error: 'unknownSupplement' });
    expect(leaks(probe.text)).toBe(false);

    // Every B screen and every API response B's browser receives.
    const reads: Promise<{ path: string; text: string }>[] = [];
    ctxB.on('response', (res) => {
      const { pathname } = new URL(res.url());
      if (pathname.startsWith('/api/')) {
        reads.push(res.text().then((text) => ({ path: pathname, text })));
      }
    });
    const page = await ctxB.newPage();
    for (const path of [
      '/hoje',
      '/semana',
      '/compras',
      '/eu',
      '/eu/casa',
      '/eu/plano',
      '/eu/suplementos',
      '/eu/medicoes',
      '/eu/estimativas',
    ]) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await Promise.all(reads);
      const text = await page.locator('body').innerText();
      expect(leaks(text), `${path} shows A's data`).toBe(false);
      // Axe does not scroll: the sticky approve bar and the fixed tab bar sit over the lower
      // cells of /semana at the phone size, so take them out of the flow.
      if (path === '/semana')
        await page.locator('nav.fixed, div.sticky').evaluateAll((els) => {
          for (const el of els) (el as HTMLElement).style.position = 'static';
        });
      await expectNoAxeViolations(page);
    }
    const bodies = await Promise.all(reads);
    const paths = new Set(bodies.map((b) => b.path));
    for (const needed of ['/api/me', '/api/household', '/api/me/measurements'])
      expect([...paths], `${needed} was captured`).toContain(needed);
    expect([...paths].some((x) => x.includes('supplement'))).toBe(true);
    for (const body of bodies) expect(leaks(body.text), body.path).toBe(false);

    // A shares every category: B's Claude still gets none of A's raw data.
    const patched = await ctxA.request.patch('/api/me/sharing', {
      headers: { origin: baseURL ?? '' },
      data: SWITCHES_ON,
    });
    expect(patched.status()).toBe(200);
    for (const reply of await callAll(claudeB)) expect(leaks(reply.text), reply.text).toBe(false);
  } finally {
    await ctxA.request.patch('/api/me/sharing', {
      headers: { origin: baseURL ?? '' },
      data: restore,
    });
    await ctxA.close();
    await ctxB.close();
    await claudeA.dispose();
    await claudeB.dispose();
  }
  info.annotations.push({ type: 'deferred', description: 'peer-category digests: 025b2b' });
});

async function callAll(claude: ClaudeSession): Promise<ToolReply[]> {
  const out: ToolReply[] = [];
  for (const [tool, args] of B_CALLS) out.push(await claude.call(tool, args));
  return out;
}

/** The caller's own sharing switches, to put them back after the test. */
async function sharingOf(request: APIRequestContext): Promise<Record<string, unknown>> {
  const res = await request.get('/api/household');
  const { members } = (await res.json()) as {
    members: { isSelf: boolean; sharing: Record<string, unknown> }[];
  };
  const self = members.find((m) => m.isSelf);
  if (!self) throw new Error('no self member');
  return self.sharing;
}
