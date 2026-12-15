import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildConfig, WELL_KNOWN_OAUTH_ROUTE } from './vercel-output.ts';
import { createHandler, parseArgs, resolveRoute, safeStaticPath } from './serve-output.ts';

const { routes } = buildConfig();
const files = new Set(['/index.html', '/assets/x.js']);
const has = (p: string): boolean => files.has(p);
const seg = fc.stringMatching(/^[a-z0-9_-]{1,8}$/);

describe('resolveRoute', () => {
  it('a missing /ocr/* file is a 404, never index.html (062d review)', () => {
    const routes = buildConfig().routes;
    const r = resolveRoute(routes, '/ocr/nope.js', () => false);
    expect(r).toMatchObject({ kind: 'static', path: '/404' });
    expect(r.headers['Content-Security-Policy']).toContain('wasm-unsafe-eval');
    expect(resolveRoute(routes, '/ocr/x.js', (p) => p === '/ocr/x.js')).toMatchObject({
      kind: 'static',
      path: '/ocr/x.js',
    });
  });

  it('AC2 /api/health is the function with security headers', () => {
    const r = resolveRoute(routes, '/api/health', has);
    expect(r.kind).toBe('function');
    expect(r.headers['Content-Security-Policy']).toBeTruthy();
    expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
  });
  it('AC2 present assets are static', () => {
    expect(resolveRoute(routes, '/assets/x.js', has)).toMatchObject({
      kind: 'static',
      path: '/assets/x.js',
    });
  });
  it.each(['/semana', '/qualquer/rota', '/apiario'])('AC2 %s falls back to index.html', (p) => {
    const r = resolveRoute(routes, p, has);
    expect(r).toMatchObject({ kind: 'static', path: '/index.html' });
    expect(r.headers['Content-Security-Policy']).toBeTruthy();
  });
  it('/ serves index.html', () => {
    expect(resolveRoute(routes, '/', has)).toMatchObject({ path: '/index.html' });
  });
  it('merges later continue headers', () => {
    expect(resolveRoute(routes, '/sw.js', (p) => p === '/sw.js').headers['Cache-Control']).toBe(
      'no-cache',
    );
  });
  it('property: always carries CSP; function iff first segment is api, OAuth/OIDC discovery or exactly /mcp', () => {
    const wellKnown = new RegExp(WELL_KNOWN_OAUTH_ROUTE);
    const first = fc.oneof(
      seg,
      fc.constantFrom(
        '.well-known',
        'api',
        'mcp',
        '.well-known/oauth-authorization-server',
        '.well-known/oauth-protected-resource',
        '.well-known/openid-configuration',
      ),
    );
    fc.assert(
      fc.property(first, fc.array(seg, { maxLength: 3 }), (head, segs) => {
        const path = `/${[head, ...segs].join('/')}`;
        const r = resolveRoute(routes, path, has);
        expect(r.headers['Content-Security-Policy']).toBeTruthy();
        expect(r.kind === 'function').toBe(
          head === 'api' || wellKnown.test(path) || path === '/mcp',
        );
      }),
      { seed: 1013, numRuns: 300 },
    );
  });
  it.each([
    '/.well-known/oauth-authorization-server/api/auth',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/openid-configuration',
    '/.well-known/openid-configuration/api/auth',
  ])('013 AC4 %s is the function', (p) => {
    expect(resolveRoute(routes, p, has).kind).toBe('function');
  });
  it('013b /mcp is the function; /mcp/x and /mcpx are the SPA', () => {
    expect(resolveRoute(routes, '/mcp', has).kind).toBe('function');
    for (const p of ['/mcp/x', '/mcpx', '/x/mcp']) {
      expect(resolveRoute(routes, p, has), p).toMatchObject({
        kind: 'static',
        path: '/index.html',
      });
    }
  });
  it('013 AC2 other /.well-known paths fall back to the SPA', () => {
    for (const p of ['/.well-known/assetlinks.json', '/.well-known/openid-configurationx']) {
      expect(resolveRoute(routes, p, has), p).toMatchObject({
        kind: 'static',
        path: '/index.html',
      });
    }
  });
  it('property: static targets never escape the root', () => {
    fc.assert(
      fc.property(
        fc.array(fc.oneof(seg, fc.constant('..'), fc.constant('%2e%2e')), { maxLength: 6 }),
        (segs) => {
          const full = safeStaticPath('/srv/static', `/${segs.join('/')}`);
          if (full !== null)
            expect(full === '/srv/static' || full.startsWith('/srv/static/')).toBe(true);
        },
      ),
    );
  });
  it('rejects traversal and NUL', () => {
    expect(safeStaticPath('/srv/static', '/../etc/passwd')).toBeNull();
    expect(safeStaticPath('/srv/static', '/a%00')).toBeNull();
    expect(safeStaticPath('/srv/static', '/%zz')).toBeNull();
  });
});

const script = fileURLToPath(new URL('./serve-output.ts', import.meta.url));
const missing = join(tmpdir(), 'prato-no-such-output');
const run = (args: string[]) =>
  spawnSync('node', [script, ...args], {
    env: { ...process.env, PRATO_OUTPUT_DIR: missing },
    encoding: 'utf8',
    timeout: 20000,
  });

describe('parseArgs (011c AC3)', () => {
  it('defaults to the bundled function on 4173', () => {
    expect(parseArgs([], {})).toEqual({ port: 4173, api: 'function' });
    expect(parseArgs(['--port', '5000'], {})).toEqual({ port: 5000, api: 'function' });
  });
  it('selects the synthetic API only for exactly --api synthetic', () => {
    expect(parseArgs(['--port', '4173', '--api', 'synthetic'], {})).toEqual({
      port: 4173,
      api: 'synthetic',
    });
    for (const bad of [['--api'], ['--api', 'Synthetic'], ['--api', 'function'], ['--api', '']]) {
      expect(parseArgs(bad, {})).toHaveProperty('error');
    }
  });
  it('refuses the synthetic API when VERCEL is set', () => {
    expect(parseArgs(['--api', 'synthetic'], { VERCEL: '1' })).toHaveProperty('error');
    expect(parseArgs([], { VERCEL: '1' })).toEqual({ port: 4173, api: 'function' });
  });
  it('rejects an invalid port', () => {
    expect(parseArgs(['--port', 'abc'], {})).toEqual({ error: 'Invalid --port value.' });
  });
  it('property: synthetic iff --api synthetic; with VERCEL set it is always an error', () => {
    const tok = fc.oneof(
      fc.constantFrom('--api', 'synthetic', 'function', '--port', '4173'),
      fc.string({ maxLength: 6 }),
    );
    fc.assert(
      fc.property(fc.array(tok, { maxLength: 6 }), fc.boolean(), (argv, vercel) => {
        const r = parseArgs(argv, vercel ? { VERCEL: '1' } : {});
        const i = argv.indexOf('--api');
        const wantsSynthetic = i >= 0 && argv[i + 1] === 'synthetic';
        if ('api' in r) expect(r.api === 'synthetic').toBe(wantsSynthetic);
        if (vercel && wantsSynthetic) expect(r).toHaveProperty('error');
      }),
      { seed: 3 },
    );
  });
});

describe('serve-output process', () => {
  it('AC3 refuses --api synthetic when VERCEL is set, before anything else', () => {
    const r = spawnSync('node', [script, '--api', 'synthetic'], {
      env: { ...process.env, PRATO_OUTPUT_DIR: missing, VERCEL: '1' },
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('VERCEL');
  });
  it('AC3 rejects an unknown --api value', () => {
    const r = run(['--api', 'nope']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('--api');
  });
  it('AC1 exits non-zero when the build output is missing', () => {
    const r = run([]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('run `pnpm build` first');
  });
  it.each([['abc'], ['70000'], ['-1'], ['1.5'], []])('AC1 rejects invalid --port %s', (...p) => {
    const r = run(['--port', ...p]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('Invalid --port');
  });
});

describe('createHandler', () => {
  it('AC1 merges headers on function responses and 404s escaping paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'prato-serve-'));
    mkdirSync(join(dir, 'static'));
    writeFileSync(join(dir, 'static', 'index.html'), '<p>ok</p>');
    const server = createServer(
      createHandler({
        routes,
        staticDir: join(dir, 'static'),
        listener: (_req, res) => {
          res.end('fn');
        },
      }),
    );
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    try {
      const fn = await fetch(`${base}/api/health`);
      expect(await fn.text()).toBe('fn');
      expect(fn.headers.get('content-security-policy')).toBeTruthy();
      expect(fn.headers.get('x-content-type-options')).toBe('nosniff');
      const esc = await fetch(`${base}/..%2f..%2fetc/passwd`);
      expect(await esc.text()).not.toContain('root:');
      const idx = await fetch(`${base}/`);
      expect(idx.status).toBe(200);
      expect(idx.headers.get('content-encoding')).toBe('gzip');
      expect(await idx.text()).toBe('<p>ok</p>');
      const plain = await fetch(`${base}/`, { headers: { 'accept-encoding': 'identity' } });
      expect(plain.headers.get('content-encoding')).toBeNull();
      expect(idx.headers.get('content-security-policy')).toBeTruthy();
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
