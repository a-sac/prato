import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';
import { testIp } from './ip.ts';

/** Set for preview runs; the local harness (synthetic API, per-test IP) is off then. */
export const EXTERNAL = !!process.env.E2E_BASE_URL;

/** Storage states written by `auth.setup.ts` (gitignored; a session of an in-memory DB). */
export const STATE = {
  a: fileURLToPath(new URL('.auth/a.json', import.meta.url)),
  b: fileURLToPath(new URL('.auth/b.json', import.meta.url)),
} as const;

/** `auth`: behind the `_app` session guard. `nav`: has the bottom nav. */
export const ROUTES = [
  { path: '/hoje', h1: ptPT.nav.today, auth: true, nav: true },
  { path: '/semana', h1: ptPT.nav.week, auth: true, nav: true },
  { path: '/compras', h1: ptPT.nav.shopping, auth: true, nav: true },
  {
    path: '/compras/recorrentes',
    h1: ptPT.screens.shopping.recurring.title,
    auth: true,
    nav: true,
  },
  { path: '/compras/lojas', h1: ptPT.screens.shopping.stores.title, auth: true, nav: true },
  { path: '/eu', h1: ptPT.nav.me, auth: true, nav: true },
  { path: '/eu/rotina', h1: ptPT.screens.routine.title, auth: true, nav: true },
  { path: '/eu/medicoes', h1: ptPT.screens.body.measurements.title, auth: true, nav: true },
  { path: '/eu/estimativas', h1: ptPT.screens.body.estimates.title, auth: true, nav: true },
  { path: '/receitas', h1: ptPT.screens.recipes.title, auth: true, nav: true },
  { path: '/receitas/nova', h1: ptPT.screens.recipes.editor.title, auth: true, nav: true },
  { path: '/entrar', h1: ptPT.auth.signIn.title, auth: false, nav: false },
  { path: '/criar-conta', h1: ptPT.auth.signUp.title, auth: false, nav: false },
  { path: '/qualquer/rota', h1: ptPT.notFound.title, auth: false, nav: false },
] as const;

/** Where the guard sends a signed-out visitor of `path` (no `next` for exactly `/hoje`). */
export function entrarUrl(path: string): string {
  return path === '/hoje' ? '/entrar' : `/entrar?next=${encodeURIComponent(path)}`;
}

/**
 * Chromium logs every 4xx response as a console error. A signed-out `/api/me` (401), a rejected
 * sign-in or sign-up and a no-longer-valid invite (400, 012c) are expected outcomes, not app errors.
 */
const EXPECTED_4XX = [
  /\/api\/me$/,
  /\/api\/auth\/sign-(in|up)\/email$/,
  // 013a: a tampered or expired signed query is a 400, shown as the invalid state.
  /\/api\/oauth\/consent-info\?/,
  // 012c: a no-longer-valid invite is a 400, shown as the invalid state.
  /\/api\/invites\/accept$/,
  // 026b: an unknown recipe id is a 404, shown as the not-found state.
  /\/api\/recipes\/[^/]+$/,
  // 026d: restoring a recipe whose name another recipe took is a 409, shown as its own notice.
  /\/api\/recipes\/[^/]+\/restore$/,
  // 026c: the create form shows a 400 (missing allergen choice) and a 409 (name taken) inline.
  /\/api\/recipes$/,
];

/** Records unexpected console errors and uncaught exceptions of `page` into `errors`. */
export function collectErrors(page: Page, errors: string[]): void {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location().url;
    if (/status of 4\d\d/.test(m.text()) && EXPECTED_4XX.some((r) => r.test(url))) return;
    errors.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
}

export const test = base.extend<{ errors: string[] }>({
  // AC5 (011c): every request of a local test (browser context and `request`) comes from its own
  // client IP, so 011's real rate limits stay on without cross-test interference. Previews keep
  // the config headers (bypass) only: Vercel overwrites `x-forwarded-for` anyway.
  extraHTTPHeaders: async ({ extraHTTPHeaders }, use, testInfo) => {
    await use(
      EXTERNAL
        ? extraHTTPHeaders
        : { ...extraHTTPHeaders, 'x-forwarded-for': testIp(testInfo.testId, testInfo.retry) },
    );
  },
  errors: async ({ page }, use) => {
    const errors: string[] = [];
    collectErrors(page, errors);
    await use(errors);
  },
});
export { expect };

/** `include`: CSS selectors to scope the scan to (default: the whole page). */
export async function expectNoAxeViolations(page: Page, include?: string[]): Promise<void> {
  let builder = new AxeBuilder({ page }).withTags([
    'wcag2a',
    'wcag2aa',
    'wcag21a',
    'wcag21aa',
    'wcag22aa',
    'best-practice',
  ]);
  // Axe does not scroll: on /semana (taller since the ideas hint, 027f) the sticky approve bar and
  // the fixed tab bar sit over the lower cells at 360x640, so take them out of the flow.
  if (new URL(page.url()).pathname === '/semana')
    await page.locator('nav.fixed, div.sticky').evaluateAll((els) => {
      for (const el of els) (el as HTMLElement).style.position = 'static';
    });
  for (const selector of include ?? []) builder = builder.include(selector);
  const { violations } = await builder.analyze();
  const report = violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(report, report.join('\n')).toEqual([]);
}
