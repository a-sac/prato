import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ptPT } from '../i18n/pt-PT.ts';
import {
  NAVIGATE_DENYLIST,
  RECEIPT_CACHE,
  RECEIPT_PRECACHE_IGNORES,
  RECEIPT_RUNTIME_MATCH,
  THEME,
  ocrCacheWillUpdate,
  pwaManifest,
  pwaOptions,
} from './options.ts';

const tokens = readFileSync(join(import.meta.dirname, '../styles/tokens.css'), 'utf8');
const denied = (p: string) => NAVIGATE_DENYLIST.some((r) => r.test(p));

describe('pwaManifest', () => {
  it('has the exact fields, strings from the catalog', () => {
    const m = pwaManifest();
    expect(m).toEqual({
      name: ptPT.app.name,
      short_name: ptPT.app.shortName,
      description: ptPT.app.description,
      lang: 'pt-PT',
      dir: 'ltr',
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: THEME.light,
      theme_color: THEME.light,
      icons: [
        { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        {
          src: 'maskable-icon-512x512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
    });
    expect(m).not.toHaveProperty('orientation');
  });

  it('theme colours match tokens.css (light, then dark)', () => {
    const bgs = [...tokens.matchAll(/--prato-bg:\s*(#[0-9a-f]{6})/gi)].map((x) => x[1]);
    expect(bgs[0]).toBe(THEME.light);
    expect(bgs[1]).toBe(THEME.dark);
  });
});

describe('pwaOptions', () => {
  const o = pwaOptions();
  const wb = o.workbox ?? {};
  it('is precache-only prompt mode with no dev SW', () => {
    expect(o.registerType).toBe('prompt');
    expect(o.injectRegister).toBe(false);
    expect(o.devOptions?.enabled).toBe(false);
    expect(wb.navigateFallback).toBe('index.html');
    expect(wb.cleanupOutdatedCaches).toBe(true);
    expect(wb.skipWaiting).toBe(false);
    expect(wb.clientsClaim).toBe(false);
    expect(wb.globPatterns).toEqual(['**/*.{js,css,html,svg,png,ico,woff2,webmanifest}']);
  });

  it('receipt libraries and OCR assets are runtime-cached, never precached (062d)', () => {
    expect(wb.globIgnores).toEqual(RECEIPT_PRECACHE_IGNORES);
    expect(wb.runtimeCaching).toHaveLength(1);
    const rule = wb.runtimeCaching?.[0];
    expect(rule?.handler).toBe('CacheFirst');
    expect(rule?.options?.cacheName).toBe(RECEIPT_CACHE);
    expect(RECEIPT_CACHE).toBe('prato-receipt-v1');
    expect(rule?.options?.expiration?.maxAgeSeconds).toBe(30 * 24 * 60 * 60);
    for (const p of [
      '/ocr/7.0.0-7.0.0-1.0.0/worker.min.js',
      '/ocr/7.0.0-7.0.0-1.0.0/por.traineddata.gz',
      '/assets/receipt-pdf-AbC123.js',
      '/assets/receipt-ocr-AbC123.js',
      '/assets/pdf.worker.min-AbC123.js',
    ])
      expect(RECEIPT_RUNTIME_MATCH.test(p)).toBe(true);
    for (const p of ['/assets/index-AbC123.js', '/api/prices', '/semana', '/assets/Talao-x.js'])
      expect(RECEIPT_RUNTIME_MATCH.test(p)).toBe(false);
  });

  it('denylist: server paths denied, SPA paths fall back', () => {
    expect(wb.navigateFallbackDenylist).toBe(NAVIGATE_DENYLIST);
    for (const p of [
      '/api',
      '/api/auth/x',
      '/mcp',
      '/api?x=1',
      '/mcp?x',
      '/.well-known/oauth-x',
      '/ocr/x',
    ]) {
      expect(denied(p)).toBe(true);
    }
    for (const p of [
      '/',
      '/semana',
      '/entrar',
      '/entrar?next=%2Fsemana',
      '/criar-conta',
      '/criar-conta?next=%2Fsemana',
      '/apiario',
      '/apix',
      '/mcpx',
      '/apix?x',
    ]) {
      expect(denied(p)).toBe(false);
    }
  });

  const seg = fc.stringMatching(/^[A-Za-z0-9._~-]{1,12}$/);
  it('property: server prefixes always denied', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('/api', '/mcp', '/.well-known'),
        fc.array(seg, { maxLength: 4 }),
        fc.option(seg, { nil: undefined }),
        (prefix, segs, q) => {
          const path = [prefix, ...segs].join('/') + (q ? `?${q}` : '');
          // Workbox tests pathname + search, so the query is included
          expect(denied(path)).toBe(prefix !== '/.well-known' || segs.length > 0);
        },
      ),
    );
  });

  it('property: other first segments never denied', () => {
    fc.assert(
      fc.property(seg, fc.array(seg, { maxLength: 3 }), (first, rest) => {
        fc.pre(!['api', 'mcp', '.well-known'].includes(first));
        expect(denied(['', first, ...rest].join('/'))).toBe(false);
      }),
    );
  });

  it('receipt cache never keeps HTML or non-200 responses (062d review)', async () => {
    const rule = wb.runtimeCaching?.[0];
    expect(rule?.options?.plugins).toEqual([{ cacheWillUpdate: ocrCacheWillUpdate }]);
    const res = (status: number, type: string) =>
      new Response(status === 204 ? null : 'x', { status, headers: { 'content-type': type } });
    const js = res(200, 'text/javascript');
    expect(await ocrCacheWillUpdate({ response: js })).toBe(js);
    const gz = res(200, 'application/gzip');
    expect(await ocrCacheWillUpdate({ response: gz })).toBe(gz);
    expect(await ocrCacheWillUpdate({ response: res(200, 'text/html; charset=utf-8') })).toBeNull();
    expect(await ocrCacheWillUpdate({ response: res(404, 'text/plain') })).toBeNull();
  });
});
