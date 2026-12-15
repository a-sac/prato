import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SYNTHETIC_MARKER } from '../e2e/users.ts';
import {
  buildConfig,
  BANK_MARKERS,
  bundleLeaks,
  buildCsp,
  LEAK_MARKERS,
  ESM_REQUIRE_BANNER,
  REACT_ARIA_STYLE_HASHES,
  funcConfig,
  headersFor,
  securityHeaders,
  WELL_KNOWN_OAUTH_ROUTE,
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

  it('routes: api, OAuth discovery and /mcp first, then filesystem, SPA fallback last', () => {
    const { version, routes } = buildConfig();
    expect(version).toBe(3);
    expect(routes.slice(4)).toEqual([
      { src: '^/api(?:/.*)?$', dest: '/api' },
      {
        src: '^/\\.well-known/(?:oauth-(?:authorization-server|protected-resource)|openid-configuration)(?:/.*)?$',
        dest: '/api',
      },
      { src: '^/mcp$', dest: '/api' },
      { handle: 'filesystem' },
      { src: '^/ocr/.*$', status: 404 },
      { src: '^/.*$', dest: '/index.html' },
    ]);
    expect(routes[0]).toEqual({ src: '^/.*$', headers: securityHeaders(), continue: true });
    const spa = routes.findIndex((r) => r.dest === '/index.html');
    expect(spa).toBe(routes.length - 1);
    const first = routes.find((r) => r.dest && r.src && new RegExp(r.src).test('/api/health'));
    expect(first?.dest).toBe('/api');
  });

  it('routes OAuth and OIDC discovery to the function and nothing else under /.well-known (013 AC4)', () => {
    const re = new RegExp(WELL_KNOWN_OAUTH_ROUTE);
    for (const p of [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-authorization-server/api/auth',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      // The function answers OIDC discovery with a JSON 404 (AC2), never the SPA.
      '/.well-known/openid-configuration',
      '/.well-known/openid-configuration/api/auth',
    ]) {
      expect(re.test(p), p).toBe(true);
    }
    for (const p of [
      '/.well-known/openid-configurationx',
      '/.well-known/assetlinks.json',
      '/.well-known/oauth-authorization-serverx',
      '/.well-known/oauth-protected-resourcex/mcp',
      '/xwell-known/oauth-protected-resource',
      '/a/.well-known/oauth-protected-resource',
    ]) {
      expect(re.test(p), p).toBe(false);
    }
    expect(
      headersFor('/.well-known/oauth-protected-resource', buildConfig().routes)['Cache-Control'],
    ).toBeUndefined();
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

  it('an /ocr/* path that is not a file is a 404, never the SPA fallback (062d review)', () => {
    const { routes } = buildConfig();
    const fsIdx = routes.findIndex((r) => r.handle === 'filesystem');
    const after = routes.slice(fsIdx + 1);
    const firstMatch = (p: string) => after.find((r) => r.src && new RegExp(r.src).test(p));
    for (const p of ['/ocr/', '/ocr/nope.js', '/ocr/7.0.0/missing.wasm'])
      expect(firstMatch(p)).toEqual({ src: '^/ocr/.*$', status: 404 });
    expect(firstMatch('/semana')?.dest).toBe('/index.html');
    expect(firstMatch('/ocrx')?.dest).toBe('/index.html');
  });

  it('/ocr/* alone gets wasm-unsafe-eval in script-src; the app CSP is unchanged (062d)', () => {
    const { routes } = buildConfig();
    const ocr = headersFor('/ocr/worker.min.js', routes)['Content-Security-Policy'] ?? '';
    expect(ocr).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(ocr).not.toMatch(/unsafe-inline|(?<!wasm-)unsafe-eval|\*/);
    expect(ocr).toContain("worker-src 'self'");
    expect(ocr).toContain("connect-src 'self'");
    for (const p of [
      '/',
      '/compras/talao',
      '/api/health',
      '/sw.js',
      '/assets/a.js',
      '/ocrx/a.js',
    ]) {
      const csp = headersFor(p, routes)['Content-Security-Policy'] ?? '';
      expect(csp).toContain("script-src 'self';");
      expect(csp).not.toContain('wasm-unsafe-eval');
    }
    expect(buildCsp()).not.toContain('wasm-unsafe-eval');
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

  it('style-src allows exactly the two React Aria runtime styles by hash, matching the installed package', () => {
    // react-aria is a dependency of react-aria-components; resolve it from there.
    const fromApp = createRequire(new URL('../package.json', import.meta.url));
    const rac = fromApp.resolve('react-aria-components/package.json');
    const reactAria = dirname(createRequire(rac).resolve('react-aria/package.json'));
    /** The `style.textContent` the library sets at runtime, as it will reach the CSP check. */
    const styleText = (file: string) => {
      const src = readFileSync(join(reactAria, 'dist/private', file), 'utf8');
      const tpl = /style\.textContent = `([\s\S]*?)`\.trim\(\)/.exec(src)?.[1];
      expect(tpl, file).toBeDefined();
      return (tpl ?? '')
        .replace(/\$\{([$\w]+)\}/g, (_, name: string) => {
          const escaped = name.replaceAll('$', '\\$');
          const value = new RegExp(`const ${escaped} = '([^']*)'`).exec(src)?.[1];
          expect(value, name).toBeDefined();
          return value ?? '';
        })
        .trim();
    };
    const hash = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

    expect(hash(styleText('interactions/usePress.mjs'))).toBe(REACT_ARIA_STYLE_HASHES.press);
    expect(hash(styleText('overlays/usePreventScroll.mjs'))).toBe(
      REACT_ARIA_STYLE_HASHES.preventScroll,
    );
    expect(buildCsp()).toContain(
      `style-src 'self' ${REACT_ARIA_STYLE_HASHES.press} ${REACT_ARIA_STYLE_HASHES.preventScroll};`,
    );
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

  it('no built client file contains recipe bank data (027 AC9)', () => {
    const dist = new URL('../dist/', import.meta.url);
    const files = (() => {
      try {
        return readdirSync(dist, { recursive: true, encoding: 'utf8' });
      } catch {
        return []; // not built yet: smoke-output.ts enforces this in `pnpm build`
      }
    })();
    for (const f of files.filter((n) => /\.(js|mjs|css|html|json)$/.test(n))) {
      expect(bundleLeaks(readFileSync(new URL(f, dist), 'utf8'), BANK_MARKERS), f).toEqual([]);
    }
    const bank = readFileSync(root('content/recipes/bank-a.json'), 'utf8');
    expect(bundleLeaks(bank, BANK_MARKERS)).toEqual([...BANK_MARKERS]);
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

describe('never shipped (011c AC7)', () => {
  const appDir = fileURLToPath(new URL('..', import.meta.url));
  const inputs = async (entry: string): Promise<string[]> => {
    const r = await build({
      entryPoints: [`${appDir}${entry}`],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      metafile: true,
      logLevel: 'silent',
      external: ['@electric-sql/pglite'],
    });
    return Object.keys(r.metafile.inputs);
  };

  it('bundleLeaks reports every marker present, in any case', () => {
    expect(bundleLeaks('const x = 1;', LEAK_MARKERS)).toEqual([]);
    expect(bundleLeaks('import "@electric-sql/PGlite"', LEAK_MARKERS)).toEqual([
      '@electric-sql/pglite',
    ]);
    expect(bundleLeaks(`s="${SYNTHETIC_MARKER.toUpperCase()}"`, LEAK_MARKERS)).toEqual([
      SYNTHETIC_MARKER,
    ]);
  });

  it('property: bundleLeaks is empty iff no marker occurs; inserted markers are found', () => {
    const markers = ['pglite', 'abc-marker'];
    fc.assert(
      fc.property(fc.string(), (s) => {
        const clean = !markers.some((m) => s.toLowerCase().includes(m));
        expect(bundleLeaks(s, markers).length === 0).toBe(clean);
      }),
      { seed: 7 },
    );
    fc.assert(
      fc.property(
        fc.string(),
        fc.nat(),
        fc.constantFrom(...markers),
        fc.boolean(),
        (s, at, m, upper) => {
          const i = at % (s.length + 1);
          const src = `${s.slice(0, i)}${upper ? m.toUpperCase() : m}${s.slice(i)}`;
          expect(bundleLeaks(src, markers)).toContain(m);
        },
      ),
      { seed: 8 },
    );
  });

  it('the production function pulls in no synthetic, test, e2e or PGlite input', async () => {
    const all = await inputs('server/vercel.ts');
    expect(all.some((p) => p.endsWith('server/vercel.ts'))).toBe(true);
    // Store paths carry peer suffixes like `@electric-sql+pglite@…`, and kysely ships an engine-less
    // PGlite dialect: match the PGlite package and drizzle's PGlite driver, plus any app path.
    const bad = all.filter(
      (p) =>
        /server\/synthetic\.ts|\/test\/|apps\/app\/e2e\/|^e2e\//.test(p) ||
        /node_modules\/(@electric-sql\/pglite|drizzle-orm\/pglite)\//i.test(p) ||
        (!p.includes('node_modules/') && /pglite/i.test(p)),
    );
    expect(bad).toEqual([]);
  });

  it('the leak markers do catch the synthetic bundle', async () => {
    const r = await build({
      entryPoints: [`${appDir}server/synthetic.ts`],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      logLevel: 'silent',
      external: ['@electric-sql/pglite'],
    });
    const source = r.outputFiles.map((f) => f.text).join('\n');
    expect(bundleLeaks(source, LEAK_MARKERS)).toEqual([...LEAK_MARKERS]);
  });

  it('the synthetic API never bundles the fast test hasher', async () => {
    const all = await inputs('server/synthetic.ts');
    expect(all.some((p) => p.endsWith('server/synthetic.ts'))).toBe(true);
    expect(all.filter((p) => p.includes('server/auth/test/'))).toEqual([]);
  });

  it('harness.ts is reachable only from *.test.ts files', () => {
    const files = ['server', 'scripts', 'e2e', 'src'].flatMap((dir) =>
      readdirSync(`${appDir}${dir}`, { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.tsx?$/.test(f))
        .map((f) => `${dir}/${f.split(sep).join('/')}`),
    );
    const importers = (target: string): string[] => {
      const base = target.replace(/\.ts$/, '');
      return files.filter((f) => {
        const src = readFileSync(`${appDir}${f}`, 'utf8');
        return [...src.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].some(
          (m) => posix.join(posix.dirname(f), m[1] ?? '').replace(/\.[jt]s$/, '') === base,
        );
      });
    };
    // Test helpers under a `test/` or `__tests__/` directory may relay it, but only to tests.
    const seen = new Set<string>();
    const queue = ['server/auth/test/harness.ts'];
    const offenders: string[] = [];
    while (queue.length) {
      const t = queue.pop() ?? '';
      for (const f of importers(t)) {
        if (seen.has(f)) continue;
        seen.add(f);
        if (f.endsWith('.test.ts')) continue;
        if (/(^|\/)(test|__tests__)\//.test(f)) queue.push(f);
        else offenders.push(f);
      }
    }
    expect(seen.size).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
