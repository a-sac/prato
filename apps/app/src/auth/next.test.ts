import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { afterAuth, hasSignedOAuthQuery, signedOAuthQuery } from './continuation.ts';
import { safeNext } from './next.ts';

const RUNS = { numRuns: 600, seed: 11_002 };
const BASES = ['https://prato.invalid', 'http://localhost:5173', 'https://prato.example.pt'];

function sameOrigin(r: string): boolean {
  return BASES.every((b) => new URL(r, b).origin === new URL(b).origin);
}

/** ASCII-only helper inputs: one entry per UTF-16 unit. */
const chars = (s: string) => Array.from({ length: s.length }, (_, i) => s.charAt(i));

/** Inserts `chars` at random positions of `s`. */
const sprinkle = (s: string, chars: string[]) =>
  fc
    .array(fc.tuple(fc.nat({ max: s.length }), fc.constantFrom(...chars)), {
      minLength: 1,
      maxLength: 4,
    })
    .map((ins) => {
      let out = s;
      for (const [i, c] of ins) out = out.slice(0, Math.min(i, out.length)) + c + out.slice(i);
      return out;
    });

const randomCase = (s: string) =>
  fc.array(fc.boolean(), { minLength: s.length, maxLength: s.length }).map((flags) =>
    chars(s)
      .map((c, i) => (flags[i] ? c.toUpperCase() : c))
      .join(''),
  );

/** Percent-encodes some characters of `s` (upper or lower hex, sometimes twice). */
const encodeSome = (s: string) =>
  fc
    .array(fc.constantFrom('keep', 'upper', 'lower', 'double'), {
      minLength: s.length,
      maxLength: s.length,
    })
    .map((modes) =>
      chars(s)
        .map((c, i) => {
          if (c === '/') return c;
          const hex = c.charCodeAt(0).toString(16).padStart(2, '0');
          switch (modes[i]) {
            case 'upper':
              return `%${hex.toUpperCase()}`;
            case 'lower':
              return `%${hex.toLowerCase()}`;
            case 'double':
              return `%25${hex}`;
            default:
              return c;
          }
        })
        .join(''),
    );

const blockedPath = fc
  .tuple(
    fc.constantFrom('/entrar', '/criar-conta', '/api', '/api/me', '/mcp', '/.well-known/x'),
    fc.constantFrom('', '/', '?x=1', '#y', '/./', '/../api'),
  )
  .map(([p, tail]) => p + (tail === '/../api' && !p.startsWith('/api') ? '' : tail));

const seg = fc.stringMatching(/^[A-Za-z0-9._~-]{1,10}$/).filter((s) => s !== '.' && s !== '..');
const safePath = fc
  .tuple(
    fc.array(seg, { minLength: 1, maxLength: 4 }),
    fc.option(fc.stringMatching(/^[a-z0-9]{1,6}=[A-Za-z0-9]{0,6}$/), { nil: undefined }),
    fc.option(fc.stringMatching(/^[A-Za-z0-9-]{1,8}$/), { nil: undefined }),
  )
  .filter(([segs]) => !['api', 'mcp', '.well-known'].includes(segs[0]?.toLowerCase() ?? ''))
  .filter(([segs]) => !['entrar', 'criar-conta'].includes(segs.join('/').toLowerCase()))
  .map(([segs, q, h]) => `/${segs.join('/')}${q ? `?${q}` : ''}${h ? `#${h}` : ''}`);

describe('safeNext', () => {
  it('examples', () => {
    expect(safeNext('/semana?x=1')).toBe('/semana?x=1');
    expect(safeNext('/compras#lista')).toBe('/compras#lista');
    expect(safeNext('/hoje')).toBe('/hoje');
    expect(safeNext('/apiario')).toBe('/apiario');
    for (const bad of [
      undefined,
      null,
      42,
      {},
      '',
      'semana',
      '//evil.example',
      '/\\evil.example',
      '\\/evil.example',
      '/\tevil',
      '/ evil',
      'https://evil.example/',
      'javascript:alert(1)',
      '/.//evil.example',
      '/entrar',
      '/Entrar/',
      '/%65ntrar',
      '/criar-conta?x=1',
      '/api',
      '/API/me',
      '/mcp',
      '/.well-known/oauth-authorization-server',
      '/%2e%77ell-known/x',
      '/x/../api/me',
      '/%2e%2e%2f%2fevil.com',
      '/hoje/..%2f..%2f%2fevil.com',
      '/hoje/%252f%252fevil.com',
      '/hoje/..%5c..%5cevil.com',
      '/hoje//evil.com',
      '/' + 'a'.repeat(1024),
    ]) {
      expect(safeNext(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('result is null or a same-origin path that is not scheme-relative', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.webUrl(), fc.webPath(), safePath), (raw) => {
        const r = safeNext(raw);
        if (r === null) return;
        expect(r.startsWith('/')).toBe(true);
        expect(r.startsWith('//')).toBe(false);
        expect(sameOrigin(r)).toBe(true);
      }),
      RUNS,
    );
  });

  it('is idempotent', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.webPath(), safePath, fc.string({ unit: 'binary' })),
        (raw) => {
          const r = safeNext(raw);
          if (r !== null) expect(safeNext(r)).toBe(r);
        },
      ),
      RUNS,
    );
  });

  it('rejects scheme-relative and backslash variants', () => {
    const host = fc.domain();
    fc.assert(
      fc.property(host, fc.constantFrom('//', '/\\', '\\/', '\\\\'), (h, prefix) => {
        expect(safeNext(prefix + h)).toBeNull();
      }),
      RUNS,
    );
  });

  it('rejects scheme-relative with tabs or newlines inserted anywhere', () => {
    fc.assert(
      fc.property(
        fc.domain().chain((h) => sprinkle(`//${h}/x`, ['\t', '\n', '\r', '\u0000', '\u007f', ' '])),
        (raw) => {
          expect(safeNext(raw)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  it('rejects absolute and dangerous schemes in any case', () => {
    fc.assert(
      fc.property(
        fc
          .constantFrom('https:', 'http:', 'javascript:', 'data:')
          .chain(randomCase)
          .chain((s) =>
            fc.tuple(
              fc.constant(s),
              fc.constantFrom('//evil.example/', 'alert(1)', 'text/html,x', '/x'),
            ),
          ),
        ([scheme, rest]) => {
          expect(safeNext(scheme + rest)).toBeNull();
          const nested = safeNext('/' + scheme + rest);
          if (nested !== null) expect(sameOrigin(nested)).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it('rejects encoded and mixed-case auth and server paths', () => {
    fc.assert(
      fc.property(blockedPath.chain(randomCase).chain(encodeSome), (raw) => {
        expect(safeNext(raw)).toBeNull();
      }),
      RUNS,
    );
  });

  it('rejects encoded slashes and dot segments that collapse into `//host`', () => {
    fc.assert(
      fc.property(
        fc
          .tuple(
            fc.constantFrom(
              '/%2e%2e%2f%2fevil.com',
              '/hoje/..%2f..%2f%2fevil.com',
              '/%2e%2e//evil.com',
              '/hoje/../..//evil.com',
              '/./%2f/evil.com',
              '/hoje/%5c%5cevil.com',
            ),
            fc.domain(),
          )
          .map(([p, host]) => p.replace('evil.com', host))
          .chain(randomCase)
          .chain(encodeSome),
        (raw) => {
          expect(safeNext(raw)).toBeNull();
        },
      ),
      RUNS,
    );
  });

  it('safe paths round-trip unchanged', () => {
    fc.assert(
      fc.property(safePath, (p) => {
        expect(safeNext(p)).toBe(p);
      }),
      RUNS,
    );
  });
});

describe('afterAuth', () => {
  it('examples', () => {
    expect(afterAuth('?next=%2Fcompras')).toEqual({ kind: 'app', href: '/compras' });
    expect(afterAuth('?next=%2Fsemana%3Fx%3D1&foo=1')).toEqual({
      kind: 'app',
      href: '/semana?x=1',
    });
    expect(afterAuth('')).toEqual({ kind: 'app', href: '/hoje' });
    expect(afterAuth('?next=https%3A%2F%2Fevil.example%2F')).toEqual({
      kind: 'app',
      href: '/hoje',
    });
    expect(afterAuth('?next=%2F%5Cevil.example')).toEqual({ kind: 'app', href: '/hoje' });
  });

  it('always returns an href that safeNext accepts', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc
            .oneof(fc.string(), fc.webPath(), safePath)
            .map((n) => `?${new URLSearchParams({ next: n }).toString()}`),
        ),
        (search) => {
          const r = afterAuth(search);
          expect(r.kind).toBe('app');
          if (r.kind === 'app') expect(safeNext(r.href)).toBe(r.href);
        },
      ),
      RUNS,
    );
  });
});

describe('afterAuth: signed OAuth query (013a)', () => {
  const signed = '?response_type=code&client_id=x&ba_param=client_id&sig=abc';

  it('a signed query continues on the server, whatever next says', () => {
    expect(afterAuth(signed)).toEqual({ kind: 'server' });
    expect(afterAuth(`${signed}&next=%2Fcompras`)).toEqual({ kind: 'server' });
  });

  it('needs both sig and ba_param', () => {
    expect(hasSignedOAuthQuery(signed)).toBe(true);
    expect(hasSignedOAuthQuery('?sig=abc')).toBe(false);
    expect(hasSignedOAuthQuery('?ba_param=client_id')).toBe(false);
    expect(hasSignedOAuthQuery('?error=invalid_client')).toBe(false);
    expect(afterAuth('?sig=abc&next=%2Fcompras')).toEqual({ kind: 'app', href: '/compras' });
  });
});

describe('signedOAuthQuery (013a)', () => {
  it('keeps sig, ba_param and the named parameters, in page order', () => {
    expect(
      signedOAuthQuery(
        '?next=%2Fx&client_id=c&state=1e3&ba_param=client_id&ba_param=state&sig=a%2Bb',
      ),
    ).toBe('client_id=c&state=1e3&ba_param=client_id&ba_param=state&sig=a%2Bb');
  });

  it('is undefined without a signed query', () => {
    expect(signedOAuthQuery('?sig=x')).toBeUndefined();
    expect(signedOAuthQuery('')).toBeUndefined();
  });
});
