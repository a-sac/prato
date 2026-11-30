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

export const ROUTES = [
  { path: '/hoje', h1: ptPT.nav.today },
  { path: '/semana', h1: ptPT.nav.week },
  { path: '/compras', h1: ptPT.nav.shopping },
  { path: '/eu', h1: ptPT.nav.me },
  { path: '/qualquer/rota', h1: ptPT.notFound.title },
] as const;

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
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console: ${m.text()}`);
    });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await use(errors);
  },
});
export { expect };

export async function expectNoAxeViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const report = violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(report, report.join('\n')).toEqual([]);
}
