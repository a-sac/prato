import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pub = (f: string) => readFileSync(join(import.meta.dirname, '../../public', f));

describe('icons', () => {
  const sizes: [string, number][] = [
    ['pwa-64x64.png', 64],
    ['pwa-192x192.png', 192],
    ['pwa-512x512.png', 512],
    ['maskable-icon-512x512.png', 512],
    ['apple-touch-icon-180x180.png', 180],
  ];
  it.each(sizes)('%s is %i px square', (file, size) => {
    const b = pub(file);
    expect(b.subarray(1, 4).toString()).toBe('PNG');
    expect(b.toString('ascii', 12, 16)).toBe('IHDR');
    expect(b.readUInt32BE(16)).toBe(size);
    expect(b.readUInt32BE(20)).toBe(size);
  });

  it('apple touch icon is opaque (no alpha channel or tRNS)', () => {
    const png = pub('apple-touch-icon-180x180.png');
    expect([4, 6]).not.toContain(png.readUInt8(25));
    expect(png.includes('tRNS')).toBe(false);
  });

  it('favicon.ico exists', () => {
    expect(pub('favicon.ico').length).toBeGreaterThan(0);
  });

  it('favicon.svg is paths only', () => {
    const svg = pub('favicon.svg').toString('utf8');
    expect(svg).not.toMatch(/<(text|image|script)|href=|xlink:/i);
  });
});
