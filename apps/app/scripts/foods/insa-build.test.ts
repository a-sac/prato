import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { INSA_OUT, INSA_SHA256, INSA_VERSION, decideInsaBuild } from './insa-build.ts';
import { SOURCES } from './sources.ts';

describe('decideInsaBuild', () => {
  const cases: [Record<string, string | undefined>, string][] = [
    [{}, 'local'],
    [{ VERCEL: '1', VERCEL_ENV: 'development' }, 'local'],
    [{ VERCEL: '0', VERCEL_ENV: 'production' }, 'local'],
    [{ VERCEL: '1', VERCEL_ENV: 'production' }, 'fetch'],
    [{ VERCEL: '1', VERCEL_ENV: 'preview' }, 'fetch'],
    [{ VERCEL: '1' }, 'fail'],
    [{ VERCEL: '1', VERCEL_ENV: 'staging' }, 'fail'],
  ];
  it.each(cases)('%j -> %s', (env, kind) => {
    expect(decideInsaBuild(env).kind).toBe(kind);
  });
  it('unknown env reports envUnknown', () => {
    expect(decideInsaBuild({ VERCEL: '1' })).toEqual({ kind: 'fail', code: 'envUnknown' });
  });
  it('never fetches unless on Vercel production or preview', () => {
    fc.assert(
      fc.property(fc.option(fc.string()), fc.option(fc.string()), (v, e) => {
        const env = { VERCEL: v ?? undefined, VERCEL_ENV: e ?? undefined };
        if (decideInsaBuild(env).kind === 'fetch') {
          expect(v).toBe('1');
          expect(['production', 'preview']).toContain(e);
        }
      }),
      { numRuns: 300, seed: 21 },
    );
  });
  it('sources.ts reuses the constants', () => {
    const c = SOURCES['insa-tca'];
    expect([c.sha256, c.version, c.out]).toEqual([INSA_SHA256, INSA_VERSION, INSA_OUT]);
  });
});
