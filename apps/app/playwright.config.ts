/// <reference types="node" />
import { defineConfig, devices } from '@playwright/test';

const CI = !!process.env.CI;
const external = process.env.E2E_BASE_URL;
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

export default defineConfig({
  testDir: 'e2e',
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
    {
      name: 'mobile-360',
      use: { ...devices['Desktop Chrome'], viewport: { width: 360, height: 640 }, hasTouch: true },
    },
    {
      name: 'mobile-360-webkit',
      use: { ...devices['Desktop Safari'], viewport: { width: 360, height: 640 } },
    },
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
  ],
  ...(external
    ? {}
    : {
        webServer: {
          command: 'node scripts/serve-output.ts --port 4173',
          url: 'http://127.0.0.1:4173/api/health',
          reuseExistingServer: !CI,
        },
      }),
});
