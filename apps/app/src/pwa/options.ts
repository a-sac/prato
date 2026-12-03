import type { VitePWAOptions } from 'vite-plugin-pwa';
import { ptPT } from '../i18n/pt-PT.ts';

/** Mirrors `--prato-bg` in `styles/tokens.css` (a test keeps them in sync). */
export const THEME = { light: '#fbf7f0', dark: '#1c1915' } as const;

/** Paths owned by the server: never answered with the SPA shell. */
// Workbox tests these against pathname + search, so anchor on '/', '?' or end.
export const NAVIGATE_DENYLIST: RegExp[] = [
  /^\/api(?:[/?]|$)/,
  /^\/mcp(?:[/?]|$)/,
  /^\/\.well-known\//,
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
      cleanupOutdatedCaches: true,
      skipWaiting: false,
      clientsClaim: false,
    },
    devOptions: { enabled: false },
  };
}
