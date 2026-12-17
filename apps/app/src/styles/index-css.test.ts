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
    ['xs', '0.75', '1.45'],
    ['sm', '0.875', '1.45'],
    ['base', '1', '1.45'],
    ['lg', '1.125', '1.45'],
    ['xl', '1.375', '1.15'],
    ['2xl', '1.75', '1.15'],
    ['3xl', '2.125', '1.15'],
  ])('sets --text-%s size and line-height', (n, rem, lh) => {
    expect(css).toContain(`--text-${n}: ${rem}rem;`);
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

describe('index.css 002c rules', () => {
  it('html has no px font size (AC1)', () => {
    const m = /\n {2}html\s*{([^}]*)}/.exec(css);
    expect(m?.[1]).not.toMatch(/font-size:\s*\d+px/);
  });

  it('follows iOS Dynamic Type on touch WebKit only (AC2)', () => {
    const m =
      /@supports \(font: -apple-system-body\) and \(-webkit-touch-callout: none\)\s*{([\s\S]*?)\n {2}}/.exec(
        css,
      );
    const body = m?.[1] ?? '';
    expect(body.indexOf('font: -apple-system-body;')).toBeGreaterThanOrEqual(0);
    expect(body.indexOf('font-family: var(--font-sans);')).toBeGreaterThan(
      body.indexOf('font: -apple-system-body;'),
    );
    expect(body).toContain('line-height: 1.45;');
  });

  it('fields never fall below 16px (AC3)', () => {
    expect(css).toMatch(/input,\s*select,\s*textarea\s*{\s*font-size: max\(1rem, 16px\);/);
  });

  it('defines the single nav offset (AC4)', () => {
    expect(css).toContain('--prato-nav-h: 4rem;');
    expect(css).toContain(
      '--prato-nav-offset: calc(var(--prato-nav-h) + env(safe-area-inset-bottom));',
    );
    expect(css).toContain('scroll-padding-bottom: calc(var(--prato-nav-offset) + 4rem);');
  });

  it('keeps focus clear of the offline banner only while it renders (AC11)', () => {
    expect(css).toMatch(
      /html:has\(\[data-offline-banner\]\)\s*{\s*scroll-padding-top: calc\(env\(safe-area-inset-top\) \+ 7rem\);/,
    );
  });

  it('nav labels scale with text until the cell is full (AC7)', () => {
    expect(css).toMatch(/\.prato-nav-label\s*{\s*font-size: min\(0\.875rem, 5\.5vw\);/);
  });
});
