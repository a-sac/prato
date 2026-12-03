import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseSearch, stringifySearch } from './search.ts';

/** Shaped like Better Auth's signed OAuth query: repeated `ba_param`, `+`, digits, base64 `sig`. */
const SIGNED =
  'response_type=code&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback' +
  '&scope=prato+offline_access&state=1e3&client_id=abc&prompt=consent' +
  '&code_challenge=E9Me-cM&code_challenge_method=S256' +
  '&resource=http%3A%2F%2F127.0.0.1%3A4173%2Fmcp&exp=1796214169&ba_iat=1796213569181' +
  '&ba_param=ba_iat&ba_param=ba_param&ba_param=client_id&ba_param=state' +
  '&sig=Owqjn%2BqA0zgBd9qai4xoewPMJUU2J5WruxJaoygmR%2FE%3D';

describe('search serialization (013a: the signed OAuth query survives the router)', () => {
  it('keeps every value a string and repeated keys as an array', () => {
    expect(parseSearch(`?${SIGNED}`)).toMatchObject({
      state: '1e3',
      exp: '1796214169',
      scope: 'prato offline_access',
      ba_param: ['ba_iat', 'ba_param', 'client_id', 'state'],
      sig: 'Owqjn+qA0zgBd9qai4xoewPMJUU2J5WruxJaoygmR/E=',
    });
  });

  it('ignores __proto__ and treats Object.prototype names as plain keys', () => {
    const search = parseSearch('?__proto__=x&__proto__[polluted]=1&constructor=c&toString=t');
    expect(Object.getPrototypeOf(search)).toBeNull();
    expect(Object.keys(search)).toEqual(['__proto__[polluted]', 'constructor', 'toString']);
    expect(Object.entries(search)).toContainEqual(['constructor', 'c']);
    expect(Object.entries(search)).toContainEqual(['toString', 't']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(stringifySearch(search)).toBe('?__proto__%5Bpolluted%5D=1&constructor=c&toString=t');
  });

  it('round-trips a signed query to the same parameters in the same order', () => {
    const out = stringifySearch(parseSearch(`?${SIGNED}`));
    expect([...new URLSearchParams(out)]).toEqual([...new URLSearchParams(SIGNED)]);
  });

  it('writes `next` and an empty search as before', () => {
    expect(stringifySearch({ next: '/semana' })).toBe('?next=%2Fsemana');
    expect(stringifySearch({})).toBe('');
    expect(stringifySearch({ next: undefined })).toBe('');
    expect(parseSearch('')).toEqual({});
  });

  it('round-trips any list of string pairs (property, seeded)', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.string(), fc.string()), { maxLength: 12 }), (pairs) => {
        const query = new URLSearchParams(pairs).toString();
        const out = stringifySearch(parseSearch(`?${query}`));
        const byKey = (q: string) => {
          const m = new Map<string, string[]>();
          for (const [k, v] of new URLSearchParams(q)) m.set(k, [...(m.get(k) ?? []), v]);
          return m;
        };
        expect(byKey(out)).toEqual(byKey(query));
      }),
      { seed: 13, numRuns: 200 },
    );
  });
});
