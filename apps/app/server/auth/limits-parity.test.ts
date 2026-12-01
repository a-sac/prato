import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as client from '../../src/auth/limits.ts';
import * as server from './http.ts';

describe('client sign-up limits (011d AC2)', () => {
  it.each(['MIN_PASSWORD_LENGTH', 'MAX_PASSWORD_LENGTH', 'MAX_NAME_LENGTH'] as const)(
    '%s matches the server',
    (k) => {
      expect(client[k]).toBe(server[k]);
    },
  );

  it('passwordrules is built from the limits', () => {
    expect(client.PASSWORD_RULES).toBe('minlength: 12; maxlength: 128;');
  });

  const EMAIL = 'c@example.com';
  const edge = fc.constantFrom(' ', '\t', '\n', ' ', '　');
  const inner = fc.oneof(
    fc.constantFrom('a', 'Ç', 'ã', ' ', '-', '😀', '𝔸', '\u{20000}'),
    // Unsafe: control, bidi, zero-width incl. ZWJ, BOM, line separator, tag, lone surrogate.
    fc.constantFrom(
      '\u0000',
      '\n',
      '\u202E',
      '\u200B',
      '\u200D',
      '\uFEFF',
      '\u2028',
      '\u{E0041}',
      '\uD800',
    ),
    fc.string({ minLength: 1, maxLength: 1 }).filter((c) => /^[A-Za-z0-9]$/.test(c)),
  );
  const name = fc
    .tuple(
      fc.array(edge, { maxLength: 3 }),
      fc.array(inner, { maxLength: 70 }),
      fc.array(edge, { maxLength: 3 }),
    )
    .map(([a, b, c]) => [...a, ...b, ...c].join(''));

  it('name and password checks agree with validateCredentials(body, true)', () => {
    fc.assert(
      fc.property(name, fc.string({ unit: 'binary', maxLength: 200 }), (n, password) => {
        const clientOk = client.checkName(n) === 'ok' && client.checkPassword(password) === 'ok';
        const serverOk = server.validateCredentials({ email: EMAIL, name: n, password }, true).ok;
        expect(clientOk).toBe(serverOk);
      }),
      { numRuns: 1000, seed: 11_004 },
    );
  });

  it('boundaries agree', () => {
    for (const len of [0, 11, 12, 128, 129]) {
      const password = 'p'.repeat(len);
      expect(client.checkPassword(password) === 'ok').toBe(
        server.validateCredentials({ email: EMAIL, name: 'N', password }, true).ok,
      );
    }
    for (const n of ['', '   ', '😀'.repeat(60), '😀'.repeat(61), ` ${'a'.repeat(60)} `]) {
      expect(client.checkName(n) === 'ok').toBe(
        server.validateCredentials({ email: EMAIL, name: n, password: 'p'.repeat(12) }, true).ok,
      );
    }
  });
});
