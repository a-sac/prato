import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isAllowedEmail, isEmailShape, normalizeEmail, parseAuthConfig } from './config.ts';

const SECRET = 'x'.repeat(32);
const RUNS = { seed: 11, numRuns: 200 };

function env(over: Record<string, string | undefined> = {}) {
  return { BETTER_AUTH_SECRET: SECRET, ALLOWED_EMAILS: 'a@example.com,b@example.com', ...over };
}

/** Synthetic emails in the basic `local@domain.tld` shape. */
const emailArb = fc
  .tuple(
    fc.stringMatching(/^[a-z0-9]{1,10}$/),
    fc.stringMatching(/^[a-z0-9]{1,10}$/),
    fc.constantFrom('com', 'pt', 'org'),
  )
  .map(([l, d, t]) => `${l}@${d}.${t}`);
const wsArb = fc.constantFrom('', ' ', '  ', '\t', ' \t ');
const caseArb = fc.array(fc.boolean(), { minLength: 40, maxLength: 40 });

function recase(s: string, flips: boolean[]): string {
  // Inputs are ASCII, so splitting into UTF-16 units is exact.
  return s
    .split('')
    .map((ch, i) => (flips[i % flips.length] ? ch.toUpperCase() : ch))
    .join('');
}

describe('parseAuthConfig (AC1)', () => {
  it('parses a local configuration', () => {
    expect(parseAuthConfig(env())).toEqual({
      ok: true,
      config: {
        environment: 'local',
        secret: SECRET,
        allowedEmails: ['a@example.com', 'b@example.com'],
        baseURL: 'http://localhost:5173',
        trustedOrigins: ['http://localhost:5173'],
      },
    });
  });

  it.each([undefined, '', 'x'.repeat(31)])('rejects secret %j', (s) => {
    expect(parseAuthConfig(env({ BETTER_AUTH_SECRET: s }))).toEqual({
      ok: false,
      reason: 'secret',
    });
  });

  it('trims, lowercases and deduplicates the allowlist', () => {
    const r = parseAuthConfig(env({ ALLOWED_EMAILS: ' A@Example.COM , a@example.com,B@x.pt ' }));
    expect(r.ok && r.config.allowedEmails).toEqual(['a@example.com', 'b@x.pt']);
  });

  it.each([
    undefined,
    '',
    ' , ',
    'a@example.com,,b@example.com',
    'a@example.com,b@example.com,c@example.com',
    'not-an-email',
    'a@example',
    'a@@example.com',
    'a b@example.com',
    'a@example.com;b@example.com',
  ])('rejects allowlist %j', (list) => {
    expect(parseAuthConfig(env({ ALLOWED_EMAILS: list }))).toEqual({
      ok: false,
      reason: 'allowlist',
    });
  });

  it('derives production origins from Vercel system env', () => {
    const r = parseAuthConfig(
      env({ VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'prato.example' }),
    );
    expect(r.ok && [r.config.environment, r.config.baseURL, r.config.trustedOrigins]).toEqual([
      'production',
      'https://prato.example',
      ['https://prato.example'],
    ]);
  });

  it('derives preview origins from the branch and deployment URLs', () => {
    const r = parseAuthConfig(
      env({
        VERCEL_ENV: 'preview',
        VERCEL_BRANCH_URL: 'prato-git-develop-x.vercel.app',
        VERCEL_URL: 'prato-abc123-x.vercel.app',
      }),
    );
    expect(r.ok && [r.config.environment, r.config.baseURL, r.config.trustedOrigins]).toEqual([
      'preview',
      'https://prato-git-develop-x.vercel.app',
      ['https://prato-git-develop-x.vercel.app', 'https://prato-abc123-x.vercel.app'],
    ]);
  });

  it.each([
    { VERCEL_ENV: 'production' },
    { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'https://prato.example' },
    { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'prato.example/x' },
    { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'prato.example:443' },
    { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'localhost' },
    { VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'b.vercel.app' },
    { VERCEL_ENV: 'preview', VERCEL_URL: 'u.vercel.app' },
    { VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'b.vercel.app', VERCEL_URL: 'evil.com@u.app' },
  ])('rejects origin env %j', (over) => {
    expect(parseAuthConfig(env(over))).toEqual({ ok: false, reason: 'origin' });
  });

  it('checks secret, then allowlist, then origin', () => {
    expect(parseAuthConfig({ VERCEL_ENV: 'production' })).toEqual({ ok: false, reason: 'secret' });
    expect(parseAuthConfig({ BETTER_AUTH_SECRET: SECRET, VERCEL_ENV: 'production' })).toEqual({
      ok: false,
      reason: 'allowlist',
    });
  });

  it('property: membership is invariant under case and surrounding whitespace', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(emailArb, { minLength: 1, maxLength: 2 }),
        fc.nat(1),
        wsArb,
        wsArb,
        caseArb,
        caseArb,
        (list, pick, w1, w2, flipsList, flipsQuery) => {
          const raw = list.map((e) => `${w1}${recase(e, flipsList)}${w2}`).join(',');
          const r = parseAuthConfig(env({ ALLOWED_EMAILS: raw }));
          if (!r.ok) return false;
          const target = list[pick % list.length] ?? '';
          return isAllowedEmail(r.config, `${w2}${recase(target, flipsQuery)}${w1}`);
        },
      ),
      RUNS,
    );
  });

  it('property: the parsed list never exceeds 2 entries', () => {
    fc.assert(
      fc.property(fc.array(emailArb, { maxLength: 6 }), (list) => {
        const r = parseAuthConfig(env({ ALLOWED_EMAILS: list.join(',') }));
        return !r.ok || (r.config.allowedEmails.length >= 1 && r.config.allowedEmails.length <= 2);
      }),
      RUNS,
    );
  });

  it('property: one malformed entry anywhere rejects the whole list', () => {
    const bad = fc.constantFrom('', 'nope', 'a@b', '@b.pt', 'a@.pt', 'a b@c.pt', 'a@b.p t');
    fc.assert(
      fc.property(
        fc.uniqueArray(emailArb, { minLength: 0, maxLength: 1 }),
        bad,
        fc.nat(1),
        (list, b, at) => {
          const entries = [...list];
          entries.splice(at % (entries.length + 1), 0, b);
          const r = parseAuthConfig(env({ ALLOWED_EMAILS: entries.join(',') }));
          return JSON.stringify(r) === JSON.stringify({ ok: false, reason: 'allowlist' });
        },
      ),
      RUNS,
    );
  });

  it('property: a failure never contains any input value', () => {
    const val = fc.option(fc.string({ minLength: 3, maxLength: 40 }), { nil: undefined });
    fc.assert(
      fc.property(val, val, val, val, val, val, (s, a, e, p, b, u) => {
        const input = {
          BETTER_AUTH_SECRET: s,
          ALLOWED_EMAILS: a,
          VERCEL_ENV: e,
          VERCEL_PROJECT_PRODUCTION_URL: p,
          VERCEL_BRANCH_URL: b,
          VERCEL_URL: u,
        };
        const r = parseAuthConfig(input);
        if (r.ok) return true;
        // A failure is exactly one of three constant objects, so it cannot carry an input value.
        return ['secret', 'allowlist', 'origin'].some(
          (reason) => JSON.stringify(r) === JSON.stringify({ ok: false, reason }),
        );
      }),
      RUNS,
    );
  });
});

describe('email helpers', () => {
  it('normalizes by trimming and lowercasing', () => {
    expect(normalizeEmail('  A@Example.COM ')).toBe('a@example.com');
  });

  it.each(['a@example.com', 'a.b+c@sub.example.pt', 'A_1-x@Example.COM'])('accepts %j', (e) => {
    expect(isEmailShape(e)).toBe(true);
  });

  it.each([
    '',
    'a',
    'a@b',
    'a@b.c',
    '.a@b.pt',
    'a..b@c.pt',
    'a@-b.pt',
    'a@b..pt',
    `${'a'.repeat(250)}@b.pt`,
  ])('rejects %j', (e) => {
    expect(isEmailShape(e)).toBe(false);
  });
});
