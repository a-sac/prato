import devServer from '@hono/vite-dev-server';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { ptPT } from './src/i18n/pt-PT.ts';

function htmlCopy(): Plugin {
  return {
    name: 'prato-html-copy',
    transformIndexHtml: (html) =>
      html
        .replace('%APP_TITLE%', `${ptPT.app.name} · ${ptPT.app.tagline}`)
        .replace('%APP_DESCRIPTION%', ptPT.app.description),
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    htmlCopy(),
    devServer({
      entry: 'server/dev.ts',
      exclude: [/^(?!\/api(\/|$))/],
    }),
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
