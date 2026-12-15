import devServer from '@hono/vite-dev-server';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig, type Plugin } from 'vite';
import { OCR_VERSION, ocrAssets } from './scripts/ocr-assets.ts';
import { devServerExclude } from './scripts/routes.ts';
import { ptPT } from './src/i18n/pt-PT.ts';
import { pwaOptions, THEME } from './src/pwa/options.ts';

function htmlCopy(): Plugin {
  return {
    name: 'prato-html-copy',
    transformIndexHtml: (html) =>
      html
        .replace('%APP_TITLE%', `${ptPT.app.name} · ${ptPT.app.tagline}`)
        .replace('%APP_DESCRIPTION%', ptPT.app.description)
        .replace(/%APP_NAME%/g, ptPT.app.name)
        .replace('%THEME_LIGHT%', THEME.light)
        .replace('%THEME_DARK%', THEME.dark),
  };
}

export default defineConfig({
  define: { __OCR_VERSION__: JSON.stringify(OCR_VERSION) },
  plugins: [
    react(),
    tailwindcss(),
    htmlCopy(),
    ocrAssets(),
    VitePWA(pwaOptions()),
    devServer({
      entry: 'server/dev.ts',
      // Forward exactly what the function serves on Vercel: /api and OAuth discovery (013 AC4).
      exclude: [devServerExclude()],
    }),
  ],
  build: {
    rolldownOptions: {
      output: {
        // Name the lazy receipt libraries (062d) so budgets and the SW precache can find them.
        chunkFileNames: (chunk) =>
          chunk.facadeModuleId?.includes('/src/receipts/extract-pdf.')
            ? 'assets/receipt-pdf-[hash].js'
            : chunk.facadeModuleId?.includes('/src/receipts/extract-image.')
              ? 'assets/receipt-ocr-[hash].js'
              : 'assets/[name]-[hash].js',
      },
    },
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // The dev auth origin is exactly http://localhost:5173 (server/dev.ts): fail fast rather than
  // drift to another port, where every sign-in would be a silent 403.
  server: { port: 5173, strictPort: true },
});
