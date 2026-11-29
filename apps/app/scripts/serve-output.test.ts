import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { buildConfig } from './vercel-output.ts';
import { resolveRoute, safeStaticPath } from './serve-output.ts';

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
