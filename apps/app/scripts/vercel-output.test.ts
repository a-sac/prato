import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildConfig,
  buildCsp,
  ESM_REQUIRE_BANNER,
  funcConfig,
  headersFor,
  securityHeaders,
} from './vercel-output.ts';

const root = (p: string) => new URL(`../../../${p}`, import.meta.url);

describe('vercel output', () => {
  it('function config is exact', () => {
    expect(funcConfig()).toEqual({
      runtime: 'nodejs24.x',
      handler: 'index.mjs',
      launcherType: 'Nodejs',
      shouldAddHelpers: false,
      supportsResponseStreaming: true,
      regions: ['fra1'],
    });
  });

  it('the ESM bundle gets a real require for CommonJS dependencies', () => {
    expect(ESM_REQUIRE_BANNER).toMatch(/from 'node:module'/);
    expect(ESM_REQUIRE_BANNER).toMatch(/const require = \w+\(import\.meta\.url\);$/);
  });

  it('routes: api first, then filesystem, SPA fallback last', () => {
    const { version, routes } = buildConfig();
    expect(version).toBe(3);
    expect(routes.slice(3)).toEqual([
      { src: '^/api(?:/.*)?$', dest: '/api' },
      { handle: 'filesystem' },
      { src: '^/.*$', dest: '/index.html' },
    ]);
    expect(routes[0]).toEqual({ src: '^/.*$', headers: securityHeaders(), continue: true });
    const spa = routes.findIndex((r) => r.dest === '/index.html');
    expect(spa).toBe(routes.length - 1);
    const first = routes.find((r) => r.dest && r.src && new RegExp(r.src).test('/api/health'));
    expect(first?.dest).toBe('/api');
  });

  it('headersFor: sw.js and manifest are no-cache, the API keeps its own caching', () => {
    const { routes } = buildConfig();
    const sw = headersFor('/sw.js', routes);
    expect(sw['Cache-Control']).toBe('no-cache');
    expect(sw['X-Content-Type-Options']).toBe('nosniff');
    expect(sw['Content-Security-Policy']).toBeDefined();
    const m = headersFor('/manifest.webmanifest', routes);
    expect(m['Content-Type']).toBe('application/manifest+json');
    expect(m['Cache-Control']).toBe('no-cache');
    expect(headersFor('/api/health', routes)['Cache-Control']).toBeUndefined();
    expect(headersFor('/semana', routes)['Cache-Control']).toBeUndefined();
  });

  it('CSP allows same-origin workers only', () => {
    expect(buildCsp()).toContain("worker-src 'self'");
  });

  it('security headers apply to SPA and API paths before routing', () => {
    const { routes } = buildConfig();
    const rule = routes[0];
    expect(rule?.continue).toBe(true);
    for (const path of ['/', '/plan', '/api/health']) {
      expect(new RegExp(rule?.src ?? '').test(path)).toBe(true);
    }
    const h = rule?.headers ?? {};
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()');
  });

  it('CSP is strict and has no unsafe-inline or wildcard', () => {
    const csp = buildCsp();
    for (const d of [
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
      "form-action 'self'",
      "connect-src 'self'",
      "script-src 'self'",
    ]) {
      expect(csp).toContain(d);
    }
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
  });

  it('built index.html has no inline script or style', () => {
    let html: string;
    try {
      html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
    } catch {
      html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    }
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/<style|\sstyle=|\sonclick=/);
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

  it('only develop and main deploy, so feature branches never create Neon preview branches', () => {
    const vc = JSON.parse(readFileSync(root('vercel.json'), 'utf8')) as {
      git?: { deploymentEnabled?: unknown };
    };
    expect(vc.git?.deploymentEnabled).toStrictEqual({ '**': false, develop: true, main: true });
  });
});
