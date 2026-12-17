import type { VitePWAOptions } from 'vite-plugin-pwa';
import { ptPT } from '../i18n/pt-PT.ts';

/** Mirrors `--prato-bg` in `styles/tokens.css` (a test keeps them in sync). */
export const THEME = { light: '#fbf7f0', dark: '#1c1915' } as const;

/** Paths owned by the server: never answered with the SPA shell. */
// Workbox tests these against pathname + search, so anchor on '/', '?' or end.
/** Workbox `cacheWillUpdate`: keep only non-HTML 200 responses in the receipt cache. */
export function ocrCacheWillUpdate({ response }: { response: Response }): Promise<Response | null> {
  const type = response.headers.get('content-type') ?? '';
  return Promise.resolve(response.status === 200 && !type.includes('text/html') ? response : null);
}

export const NAVIGATE_DENYLIST: RegExp[] = [
  /^\/api(?:[/?]|$)/,
  /^\/mcp(?:[/?]|$)/,
  /^\/\.well-known\//,
  /^\/ocr\//,
];

export function pwaManifest() {
  return {
    name: ptPT.app.name,
    short_name: ptPT.app.shortName,
    description: ptPT.app.description,
    lang: 'pt-PT',
    dir: 'ltr' as const,
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone' as const,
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
  };
}

/**
 * Receipt reading (062d) is lazy and large: the pdf.js and Tesseract.js chunks, the pdf.js worker
 * and `/ocr/*` stay out of the precache and are cached on first use instead (CacheFirst).
 */
export const RECEIPT_CACHE = 'prato-receipt-v1';
export const RECEIPT_PRECACHE_IGNORES = [
  '**/receipt-pdf-*',
  '**/receipt-ocr-*',
  '**/pdf.worker*',
  'ocr/**',
];
export const RECEIPT_RUNTIME_MATCH = /\/(?:ocr\/|assets\/(?:receipt-(?:pdf|ocr)-|pdf\.worker))/;

export function pwaOptions(): Partial<VitePWAOptions> {
  return {
    registerType: 'prompt',
    injectRegister: false,
    strategies: 'generateSW',
    manifest: pwaManifest(),
    includeAssets: ['favicon.svg', 'favicon.ico', 'apple-touch-icon-180x180.png'],
    workbox: {
      navigateFallback: 'index.html',
      navigateFallbackDenylist: NAVIGATE_DENYLIST,
      globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2,webmanifest}'],
      globIgnores: RECEIPT_PRECACHE_IGNORES,
      runtimeCaching: [
        {
          urlPattern: ({ url }: { url: URL }) => RECEIPT_RUNTIME_MATCH.test(url.pathname),
          handler: 'CacheFirst' as const,
          options: {
            cacheName: RECEIPT_CACHE,
            cacheableResponse: { statuses: [200] },
            // 062d review: never keep an HTML page (an SPA fallback) as an OCR asset.
            plugins: [{ cacheWillUpdate: ocrCacheWillUpdate }],
            // /ocr/<versions>/ URLs change on a Tesseract bump; the age cap also drops old entries.
            expiration: { maxEntries: 20, maxAgeSeconds: 30 * 24 * 60 * 60 },
          },
        },
      ],
      cleanupOutdatedCaches: true,
      skipWaiting: false,
      clientsClaim: false,
    },
    devOptions: { enabled: false },
  };
}
