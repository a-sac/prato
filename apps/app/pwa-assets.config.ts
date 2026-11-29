import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config';
import { THEME } from './src/pwa/options.ts';

export default defineConfig({
  headLinkOptions: { preset: '2023' },
  preset: {
    ...minimal2023Preset,
    maskable: { ...minimal2023Preset.maskable, resizeOptions: { background: THEME.light } },
    apple: { ...minimal2023Preset.apple, resizeOptions: { background: THEME.light } },
  },
  images: ['public/favicon.svg'],
});
