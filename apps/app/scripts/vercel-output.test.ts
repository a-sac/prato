import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildConfig, funcConfig } from './vercel-output.ts';

const root = (p: string) => new URL(`../../../${p}`, import.meta.url);

describe('vercel output', () => {
  it('function config is exact', () => {
    expect(funcConfig()).toEqual({
      runtime: 'nodejs24.x',
      handler: 'index.mjs',
      launcherType: 'Nodejs',
      shouldAddHelpers: false,
      supportsResponseStreaming: true,
    });
  });

  it('routes: api first, then filesystem, SPA fallback last', () => {
    const { version, routes } = buildConfig();
    expect(version).toBe(3);
    expect(routes).toEqual([
      { src: '^/api(?:/.*)?$', dest: '/api' },
      { handle: 'filesystem' },
      { src: '^/.*$', dest: '/index.html' },
    ]);
    const spa = routes.findIndex((r) => r.dest === '/index.html');
    expect(spa).toBe(routes.length - 1);
    const first = routes.find((r) => r.src && new RegExp(r.src).test('/api/health'));
    expect(first?.dest).toBe('/api');
  });

  it('vercel.json pins the same pnpm as packageManager', () => {
    const pkg = JSON.parse(readFileSync(root('package.json'), 'utf8')) as {
      packageManager: string;
    };
    const v = pkg.packageManager.replace('pnpm@', '');
    const vc = JSON.parse(readFileSync(root('vercel.json'), 'utf8')) as Record<string, unknown>;
    expect(vc.framework).toBeNull();
    expect(vc.installCommand).toBe(`npx --yes pnpm@${v} install --frozen-lockfile`);
    expect(vc.buildCommand).toBe(`npx --yes pnpm@${v} --filter @prato/app build`);
  });
});
