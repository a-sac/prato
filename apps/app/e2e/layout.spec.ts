import { ptPT } from '../src/i18n/pt-PT.ts';
import { EXTERNAL, STATE, expect, expectNoAxeViolations, test } from './fixtures.ts';
import type { Locator, Page } from '@playwright/test';

test.skip(EXTERNAL, 'needs the stored synthetic session');
test.use({ storageState: STATE.a });
// eslint-disable-next-line no-empty-pattern -- Playwright requires an object pattern
test.beforeEach(({}, info) => {
  test.skip(info.project.name === 'desktop', 'phone layout');
});

const nav = (page: Page) => page.getByRole('navigation', { name: ptPT.nav.label });

async function toBottom(page: Page) {
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await page.waitForTimeout(100);
}

/** The last focusable element in `main` sits above the nav and is the one hit at its centre. */
async function expectLastFocusableClear(page: Page) {
  // Sections below the fold load after the first paint and grow the page, so scroll and measure
  // again until the layout settles.
  await expect(async () => {
    await toBottom(page);
    const r = await page.evaluate(() => {
      const main = document.querySelector('main');
      const sel =
        'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex="0"]';
      const items = [...(main?.querySelectorAll<HTMLElement>(sel) ?? [])].filter(
        (e) => e.getClientRects().length > 0,
      );
      const last = items.at(-1);
      const navEl = document.querySelector('nav');
      if (!last || !navEl) return null;
      const b = last.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return {
        bottom: b.bottom,
        navTop: navEl.getBoundingClientRect().top,
        hit: !!hit && (hit === last || last.contains(hit)),
      };
    });
    expect(r).not.toBeNull();
    expect(r?.bottom).toBeLessThanOrEqual(r?.navTop ?? 0);
    expect(r?.hit).toBe(true);
  }).toPass();
}

for (const viewport of [
  { width: 360, height: 640 },
  { width: 640, height: 360 },
]) {
  test.describe(`${String(viewport.width)}x${String(viewport.height)}`, () => {
    test.use({ viewport });
    for (const path of ['/eu', '/receitas/nova']) {
      test(`AC6 last element clear of the nav on ${path}`, async ({ page }) => {
        await page.goto(path);
        await expect(page.locator('h1')).toBeVisible();
        await expectLastFocusableClear(page);
      });
    }
    for (const path of ['/hoje', '/receitas/nova']) {
      test(`a11y ${path} light and dark`, async ({ page }) => {
        for (const scheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.goto(path);
          await expect(page.locator('h1')).toBeVisible();
          await expectNoAxeViolations(page);
        }
      });
    }
  });
}

test.describe('200% text at 360px', () => {
  test.use({ viewport: { width: 360, height: 640 } });
  for (const path of ['/eu', '/receitas/nova']) {
    test(`AC6/AC7 ${path}`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('h1')).toBeVisible();
      // CSSOM write, not an inline <style>: the app's CSP blocks injected style tags.
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await expectLastFocusableClear(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        await page.evaluate(() => window.innerWidth),
      );
      const links = await nav(page)
        .getByRole('link')
        .evaluateAll((els) =>
          els.map((el) => {
            const b = el.getBoundingClientRect();
            const label = el.querySelector('span');
            return {
              left: b.left,
              right: b.right,
              w: b.width,
              h: b.height,
              fits: !!label && label.scrollWidth <= label.clientWidth,
            };
          }),
        );
      expect(links).toHaveLength(4);
      for (const [i, l] of links.entries()) {
        expect(l.fits).toBe(true);
        expect(l.w).toBeGreaterThanOrEqual(44);
        expect(l.h).toBeGreaterThanOrEqual(44);
        const next = links[i + 1];
        if (next) expect(l.right).toBeLessThanOrEqual(next.left + 0.5);
      }
    });
  }
});

test.describe('offline banner', () => {
  test.use({ viewport: { width: 360, height: 640 } });

  const expectFieldClear = async (page: Page, banner: Locator) => {
    await page.locator('main input, main textarea, main select').first().focus();
    // WebKit does not reveal a programmatically focused element; scroll it into view as
    // a user's tap or Tab would. scrollIntoView honours scroll-padding-top (the AC11 rule).
    await page.evaluate(() => {
      document.activeElement?.scrollIntoView({ block: 'nearest' });
    });
    const field = await page.evaluate(() => document.activeElement?.getBoundingClientRect().top);
    const bottom = await banner.evaluate((e) => e.getBoundingClientRect().bottom);
    expect(field ?? 0).toBeGreaterThanOrEqual(bottom);
  };

  test('AC10 sticky, inside the viewport, gone when back online', async ({ page, context }) => {
    await page.goto('/receitas/nova');
    await expect(page.locator('h1')).toBeVisible();
    await context.setOffline(true);
    const banner = page.locator('[data-offline-banner]');
    await expect(banner).toBeVisible();
    const h1Top = await page.locator('h1').evaluate((e) => e.getBoundingClientRect().top);
    const at0 = await banner.evaluate((e) => e.getBoundingClientRect().bottom);
    expect(h1Top).toBeGreaterThanOrEqual(at0);
    await toBottom(page);
    const box = await banner.evaluate((e) => {
      const b = e.getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, h: window.innerHeight };
    });
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(box.h);
    // AC11: a focused field is not left under the banner.
    await expectFieldClear(page, banner);
    // Same at 200% text, where the offline copy wraps to more lines.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    await expectFieldClear(page, banner);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
    await context.setOffline(false);
    await expect(banner).toHaveCount(0);
  });

  test('a11y offline on /hoje', async ({ page, context }) => {
    await page.goto('/hoje');
    await expect(page.locator('h1')).toBeVisible();
    await context.setOffline(true);
    await expect(page.locator('[data-offline-banner]')).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
