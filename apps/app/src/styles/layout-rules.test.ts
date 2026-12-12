import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(process.cwd(), 'src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'test' ? [] : walk(p);
    return /\.(tsx|css)$/.test(name) && !name.includes('.test.') ? [p] : [];
  });
}

const files = walk(root).map((p) => ({
  path: relative(root, p).replaceAll('\\', '/'),
  text: readFileSync(p, 'utf8'),
}));

describe('layout source rules', () => {
  it('no literal nav height in a bottom or padding value (AC4)', () => {
    const bad = files.filter(
      ({ path, text }) =>
        path !== 'index.css' && /4\.5rem|\b72px\b|(bottom|pb)-\[[^\]]*\b4rem\b/.test(text),
    );
    expect(bad.map((f) => f.path)).toEqual([]);
    const css = files.find((f) => f.path === 'index.css')?.text ?? '';
    expect(css).not.toMatch(/4\.5rem|72px/);
  });

  it('no px font sizes (AC1)', () => {
    const bad = files.filter(({ text }) => /text-\[\d+px\]|font-size:\s*\d+px/.test(text));
    expect(bad.map((f) => f.path)).toEqual([]);
  });

  it('LoadingState is only a router pendingComponent (AC8)', () => {
    const allowed = ['components/states.tsx', 'router.tsx', 'shell/AppLayout.tsx'];
    const bad = files.filter(
      ({ path, text }) => !allowed.includes(path) && /<LoadingState\b/.test(text),
    );
    expect(bad.map((f) => f.path)).toEqual([]);
  });
});
