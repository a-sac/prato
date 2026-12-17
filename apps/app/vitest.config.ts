import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const alias = {
  '@': fileURLToPath(new URL('./src', import.meta.url)),
  'virtual:pwa-register/react': fileURLToPath(
    new URL('./src/test/pwa-register-stub.ts', import.meta.url),
  ),
};

export default defineConfig({
  resolve: { alias },
  test: {
    // Local runs share a 4-CPU machine with parallel agents; CI keeps Vitest's default.
    ...(process.env.CI ? {} : { maxWorkers: 2 }),
    passWithNoTests: true,
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'web',
          // Lazy route chunks (066h) are transformed on first import, which can exceed 5 s under load.
          testTimeout: 20_000,
          environment: 'jsdom',
          include: ['src/**/*.test.{ts,tsx}'],
          // Runs the real production build, which needs Node (the PWA plugin), not jsdom.
          exclude: ['src/perf/**', 'node_modules/**'],
          setupFiles: ['src/test/setup.ts'],
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'node',
          environment: 'node',
          // PGlite (server/db) boots and migrates a wasm Postgres template per worker in the first
          // beforeEach (~10 s idle). On a loaded machine (parallel agents, CI) that cold start has
          // exceeded 30 s, so hooks and tests get a wide budget.
          testTimeout: 60_000,
          hookTimeout: 120_000,
          include: [
            'server/**/*.test.ts',
            'scripts/**/*.test.ts',
            'e2e/**/*.test.ts',
            'src/perf/**/*.test.ts',
          ],
        },
      },
    ],
  },
});
