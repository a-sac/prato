import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type Page } from '@playwright/test';
import { ptPT } from '../src/i18n/pt-PT.ts';

export const ROUTES = [
  { path: '/hoje', h1: ptPT.nav.today },
  { path: '/semana', h1: ptPT.nav.week },
  { path: '/compras', h1: ptPT.nav.shopping },
  { path: '/eu', h1: ptPT.nav.me },
  { path: '/qualquer/rota', h1: ptPT.notFound.title },
] as const;

export const test = base.extend<{ errors: string[] }>({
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
