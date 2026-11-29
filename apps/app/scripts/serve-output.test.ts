import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildConfig } from './vercel-output.ts';
import { createHandler, resolveRoute, safeStaticPath } from './serve-output.ts';

const { routes } = buildConfig();
const files = new Set(['/index.html', '/assets/x.js']);
const has = (p: string): boolean => files.has(p);
const seg = fc.stringMatching(/^[a-z0-9_-]{1,8}$/);

describe('resolveRoute', () => {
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
  it('property: always carries CSP; function iff first segment is exactly api', () => {
    fc.assert(
      fc.property(fc.array(seg, { maxLength: 4 }), (segs) => {
        const r = resolveRoute(routes, `/${segs.join('/')}`, has);
        expect(r.headers['Content-Security-Policy']).toBeTruthy();
        expect(r.kind === 'function').toBe(segs[0] === 'api');
      }),
    );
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

describe('serve-output process', () => {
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
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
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
      expect(idx.headers.get('content-security-policy')).toBeTruthy();
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
