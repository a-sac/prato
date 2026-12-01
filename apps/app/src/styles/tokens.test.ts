import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');

const NAMES = [
  'bg',
  'surface',
  'surface-2',
  'ink',
  'ink-muted',
  'primary',
  'on-primary',
  'tomato',
  'butter',
  'line',
  'success',
  'warning',
  'field-border',
  'danger',
  'info',
  'danger-soft',
  'warning-soft',
  'success-soft',
  'info-soft',
];

function parseBlock(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--prato-([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    if (m[1] && m[2]) out[m[1]] = m[2];
  }
  return out;
}

const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const light = parseBlock(css.slice(0, darkStart));
const dark = parseBlock(css.slice(darkStart));

function lin(hex: string, i: number): number {
  const c = parseInt(hex.slice(i, i + 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function lum(hex: string): number {
  return 0.2126 * lin(hex, 1) + 0.7152 * lin(hex, 3) + 0.0722 * lin(hex, 5);
}
function contrast(a: string, b: string): number {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function pick(theme: Record<string, string>, name: string): string {
  const v = theme[name];
  if (v === undefined) throw new Error(`missing token ${name}`);
  return v;
}

describe.each([
  ['light', light],
  ['dark', dark],
] as const)('tokens (%s)', (_name, theme) => {
  it('defines every token', () => {
    for (const n of NAMES) expect(theme[n], n).toBeDefined();
  });

  it('meets WCAG AA contrast', () => {
    const c = (a: string, b: string) => contrast(pick(theme, a), pick(theme, b));
    for (const bg of ['bg', 'surface', 'surface-2']) {
      expect(c('ink', bg), `ink on ${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(c('ink-muted', bg), `ink-muted on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const bg of ['bg', 'surface']) {
      expect(c('primary', bg), `primary on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(c('on-primary', 'primary')).toBeGreaterThanOrEqual(4.5);
    expect(c('primary', 'bg')).toBeGreaterThanOrEqual(3);
  });

  it('field border and tone icons/borders reach 3:1 non-text contrast', () => {
    const c = (a: string, b: string) => contrast(pick(theme, a), pick(theme, b));
    for (const bg of ['bg', 'surface']) {
      for (const tok of ['field-border', 'danger', 'warning', 'success', 'info']) {
        expect(c(tok, bg), `${tok} on ${bg}`).toBeGreaterThanOrEqual(3);
      }
    }
    for (const tone of ['danger', 'warning', 'success', 'info']) {
      expect(c(tone, `${tone}-soft`), `${tone} on soft`).toBeGreaterThanOrEqual(3);
    }
  });

  it('feedback tones pass AA for text, icon and border', () => {
    const c = (a: string, b: string) => contrast(pick(theme, a), pick(theme, b));
    for (const tone of ['danger', 'warning', 'success', 'info']) {
      const soft = `${tone}-soft`;
      expect(c('ink', soft), `ink on ${soft}`).toBeGreaterThanOrEqual(4.5);
      expect(c('ink-muted', soft), `ink-muted on ${soft}`).toBeGreaterThanOrEqual(4.5);
      expect(c(tone, soft), `${tone} on ${soft}`).toBeGreaterThanOrEqual(4.5);
      for (const bg of ['bg', 'surface']) {
        expect(c(tone, bg), `${tone} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
