import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Lets timing tests allow for v8 coverage instrumentation (spec 061 AC7). Vitest has no
    // runtime flag for this, so it reads the CLI argument: coverage switched on through config or
    // env (not `--coverage`) would run unscaled.
    provide: { coverage: process.argv.includes('--coverage') },
    // Local runs share a 4-CPU machine with parallel agents; CI keeps Vitest's default.
    ...(process.env.CI ? {} : { maxWorkers: 2 }),
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Property tests (fast-check, 200 runs) can exceed the 5 s default on a loaded CI runner.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/**/*.test.ts'],
      thresholds: { lines: 90, branches: 90, functions: 90, statements: 90 },
    },
  },
});
