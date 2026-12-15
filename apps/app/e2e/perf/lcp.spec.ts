/**
 * Spec 066i P2: Largest Contentful Paint on a mid phone. Chromium only, one worker, run as its own
 * step (`pnpm test:e2e:perf`, project `perf-lcp`). 360x800, 4x CPU slowdown, 150 ms RTT and
 * 1.6 Mbps down (Lighthouse mobile), a fresh context per load (no service worker, no HTTP cache).
 * The median of five loads of `/entrar` and of signed-in `/hoje` must stay within the budget.
 */
import { devices, expect, test, type Browser } from '@playwright/test';
import { STATE } from '../fixtures.ts';

export const LCP_BUDGET_MS = 2500;
const LOADS = 5;
const THROTTLE = {
  cpuRate: 4,
  latencyMs: 150,
  downBytesPerS: (1.6 * 1024 * 1024) / 8,
  upBytesPerS: (750 * 1024) / 8,
} as const;

export function median(values: number[]): number {
  const s = [...values].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

async function lcpOnce(browser: Browser, baseURL: string, path: string, signedIn: boolean) {
  const context = await browser.newContext({
    ...devices['Desktop Chrome'],
    viewport: { width: 360, height: 800 },
    hasTouch: true,
    baseURL,
    serviceWorkers: 'block',
    ...(signedIn ? { storageState: STATE.a } : {}),
  });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as { __lcp: number };
      w.__lcp = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.__lcp = e.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE.cpuRate });
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: THROTTLE.latencyMs,
      downloadThroughput: THROTTLE.downBytesPerS,
      uploadThroughput: THROTTLE.upBytesPerS,
    });
    await page.goto(path, { waitUntil: 'load' });
    await page.locator('h1').first().waitFor();
    await page.waitForLoadState('networkidle');
    // Let a late candidate (data-driven content) be reported before reading the last one.
    await page.waitForTimeout(500);
    return await page.evaluate(() => (window as unknown as { __lcp: number }).__lcp);
  } finally {
    await context.close();
  }
}

for (const [path, signedIn] of [
  ['/entrar', false],
  ['/hoje', true],
] as const) {
  test(`LCP of ${path} (median of ${String(LOADS)}) is within ${String(LCP_BUDGET_MS)} ms`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const runs: number[] = [];
    for (let i = 0; i < LOADS; i++)
      runs.push(await lcpOnce(browser, baseURL ?? '', path, signedIn));
    const m = median(runs);
    const line = `LCP ${path}: median ${String(Math.round(m))} ms (runs ${runs.map((r) => String(Math.round(r))).join(', ')}; budget ${String(LCP_BUDGET_MS)} ms)`;
    console.log(`::notice title=LCP ${path}::${line}`);
    test.info().annotations.push({ type: 'lcp', description: line });
    expect(
      runs.every((r) => r > 0),
      'every load reported an LCP',
    ).toBe(true);
    expect(m, line).toBeLessThanOrEqual(LCP_BUDGET_MS);
  });
}
