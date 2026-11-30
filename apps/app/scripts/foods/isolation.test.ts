import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SOURCES } from './sources.ts';

const dir = new URL('./', import.meta.url);

describe('network isolation', () => {
  it('fetch( appears only in cli.ts', () => {
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'cli.ts')
      .filter((f) => readFileSync(new URL(f, dir), 'utf8').includes('fetch('));
    expect(offenders).toEqual([]);
    expect(readFileSync(new URL('cli.ts', dir), 'utf8')).toContain('fetch(');
  });
  it('INSA output goes only to the gitignored cache', () => {
    expect(SOURCES['insa-tca'].out.startsWith('.cache/')).toBe(true);
    expect(SOURCES.ciqual.out.startsWith('content/foods/sources/')).toBe(true);
  });
  it('the CLI takes no path arguments and never names data/', () => {
    expect(readFileSync(new URL('cli.ts', dir), 'utf8')).not.toMatch(/['"`/]data\//);
  });
});
