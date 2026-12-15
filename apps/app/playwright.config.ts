/// <reference types="node" />
import { defineConfig, devices } from '@playwright/test';

const CI = !!process.env.CI;
const external = process.env.E2E_BASE_URL;
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
const dependencies = external ? [] : ['setup'];

// Acceptance scenarios (spec 066): they change A's and B's shared synthetic data (plan, week,
// list), so they run after every other project, one scenario at a time, Chromium first and then
// WebKit, as a chain of projects.
const ACCEPTANCE = ['s1', 's2', 's3', 's4', 's5', 's9'] as const;
const ACCEPTANCE_DIR = /acceptance[\\/]/;
const acceptanceProjects = (['chromium', 'webkit'] as const).flatMap((browser, b) =>
  ACCEPTANCE.map((scenario, i) => {
    const previous = i > 0 ? `acceptance-${browser}-${ACCEPTANCE[i - 1] ?? ''}` : null;
    const first =
      b === 0
        ? ['mobile-360', 'mobile-360-webkit', 'desktop']
        : [`acceptance-chromium-${ACCEPTANCE[ACCEPTANCE.length - 1] ?? ''}`];
    return {
      name: `acceptance-${browser}-${scenario}`,
      testMatch: new RegExp(`acceptance[\\\\/]${scenario}-.*\\.spec\\.ts$`),
      dependencies: previous ? [previous] : first,
      use:
        browser === 'chromium'
          ? { ...devices['Desktop Chrome'], viewport: { width: 360, height: 640 }, hasTouch: true }
          : { ...devices['Desktop Safari'], viewport: { width: 360, height: 640 } },
    };
  }),
);

export default defineConfig({
  testDir: 'e2e',
  // `*.test.ts` in e2e/ are Vitest unit tests (e.g. ip.test.ts).
  testMatch: /\.spec\.ts$/,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: external ?? 'http://127.0.0.1:4173',
    // Traces, videos and screenshots would hold the bypass header: off for previews.
    trace: external ? 'off' : 'on-first-retry',
    video: 'off',
    screenshot: 'off',
    ...(external && bypass
      ? {
          extraHTTPHeaders: {
            'x-vercel-protection-bypass': bypass,
            'x-vercel-set-bypass-cookie': 'true',
          },
        }
      : {}),
  },
  projects: [
    // Local only (spec 011c): signs A and B in on the synthetic API and stores their sessions.
    ...(external ? [] : [{ name: 'setup', testMatch: /auth\.setup\.ts$/ }]),
    {
      name: 'mobile-360',
      testIgnore: ACCEPTANCE_DIR,
      dependencies,
      use: { ...devices['Desktop Chrome'], viewport: { width: 360, height: 640 }, hasTouch: true },
    },
    {
      name: 'mobile-360-webkit',
      testIgnore: ACCEPTANCE_DIR,
      dependencies,
      use: { ...devices['Desktop Safari'], viewport: { width: 360, height: 640 } },
    },
    {
      name: 'desktop',
      testIgnore: ACCEPTANCE_DIR,
      dependencies,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    ...acceptanceProjects,
  ],
  ...(external
    ? {}
    : {
        webServer: {
          // Synthetic in-process API (spec 011c): fresh in-memory DB on every run, never reused.
          command: 'node scripts/serve-output.ts --port 4173 --api synthetic',
          url: 'http://127.0.0.1:4173/api/health',
          reuseExistingServer: false,
          timeout: 120_000,
        },
      }),
});
