import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

describe('index.css theme (AC10)', () => {
  it.each([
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
  ])('exposes --color-%s', (n) => {
    expect(css).toContain(`--color-${n}: var(--prato-${n});`);
  });

  it.each(['card: 16px', 'input: 12px', 'chip: 999px'])('exposes --radius-%s', (r) => {
    expect(css).toContain(`--radius-${r};`);
  });

  it.each([
    ['xs', '12', '1.45'],
    ['sm', '14', '1.45'],
    ['base', '16', '1.45'],
    ['lg', '18', '1.45'],
    ['xl', '22', '1.15'],
    ['2xl', '28', '1.15'],
    ['3xl', '34', '1.15'],
  ])('sets --text-%s size and line-height', (n, px, lh) => {
    expect(css).toContain(`--text-${n}: ${px}px;`);
    expect(css).toContain(`--text-${n}--line-height: ${lh};`);
  });

  it('defines display and sans fonts', () => {
    expect(css).toMatch(/--font-display:\s*'Fraunces Variable'/);
    expect(css).toMatch(/--font-sans:\s*'Figtree Variable'/);
  });

  it('aliases shadcn variables to Prato tokens', () => {
    expect(css).toMatch(/--accent:\s*var\(--prato-surface-2\);/);
    expect(css).toMatch(/--destructive:\s*var\(--prato-danger\);/);
    expect(css).toMatch(/--color-destructive:\s*var\(--destructive\);/);
  });
});

describe('index.css base rules (AC11)', () => {
  it('has a 2px herb focus-visible outline with 2px offset', () => {
    const m = /:focus-visible\s*{([^}]*)}/.exec(css);
    expect(m?.[1]).toContain('outline: 2px solid var(--prato-primary);');
    expect(m?.[1]).toContain('outline-offset: 2px;');
  });

  it('has a prefers-reduced-motion block', () => {
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
