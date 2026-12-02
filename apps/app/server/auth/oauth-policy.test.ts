import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { flooredCacheHeaders, withPinnedCacheFloor } from './auth.ts';
import {
  CLAUDE_CALLBACK,
  CLAUDE_CIMD_CLIENT_ID,
  CLAUDE_CIMD_CLIENT_IDS,
  CLAUDE_CODE_CIMD_CLIENT_ID,
  isAllowedRedirectUri,
  isMetadataDocumentUrlAllowed,
  withConsentPrompt,
  withDefaultResource,
} from './oauth-policy.ts';

const RUNS = { seed: 1013, numRuns: 300 };

const loopbackHost = fc.constantFrom('localhost', '127.0.0.1', '[::1]');
const port = fc.integer({ min: 1, max: 65535 });
const segment = fc.stringMatching(/^[A-Za-z0-9._~-]{1,12}$/);
const path = fc.array(segment, { maxLength: 4 }).map((s) => s.map((x) => `/${x}`).join(''));

describe('isAllowedRedirectUri (013 AC5)', () => {
  it('accepts exactly the claude.ai callback', () => {
    expect(CLAUDE_CALLBACK).toBe('https://claude.ai/api/mcp/auth_callback');
    expect(isAllowedRedirectUri(CLAUDE_CALLBACK)).toBe(true);
  });

  it('accepts http loopback with any port and path', () => {
    fc.assert(
      fc.property(loopbackHost, fc.option(port), path, (host, p, pth) => {
        const uri = `http://${host}${p === null ? '' : `:${String(p)}`}${pth}`;
        expect(isAllowedRedirectUri(uri)).toBe(true);
      }),
      RUNS,
    );
  });

  it('rejects loopback with a query, fragment, credentials or a bad port', () => {
    fc.assert(
      fc.property(
        loopbackHost,
        path,
        fc.constantFrom('?a=1', '#f', '?', '#'),
        (host, pth, suffix) => {
          expect(isAllowedRedirectUri(`http://${host}:8080${pth}${suffix}`)).toBe(false);
        },
      ),
      RUNS,
    );
    for (const uri of [
      'http://user@localhost/cb',
      'http://user:pw@127.0.0.1:1234/cb',
      'http://localhost@evil.example/cb',
      'http://localhost:80@evil.example/cb',
      'http://localhost:/cb',
      'http://localhost:0/cb',
      'http://localhost:65536/cb',
      'http://localhost:123456/cb',
      'http://localhost\\@evil.example/cb',
      'http://localhost/c b',
    ]) {
      expect(isAllowedRedirectUri(uri), uri).toBe(false);
    }
  });

  it('rejects lookalikes and near misses', () => {
    for (const uri of [
      'https://claude.ai.evil.com/api/mcp/auth_callback',
      'https://claude.ai/api/mcp/auth_callback/',
      'https://claude.ai/api/mcp/auth_callback?x=1',
      'https://claude.ai/api/mcp/auth_callback#x',
      'http://claude.ai/api/mcp/auth_callback',
      'https://user@claude.ai/api/mcp/auth_callback',
      'https://claude.ai:443/api/mcp/auth_callback',
      'https://CLAUDE.AI/api/mcp/auth_callback',
      'https://claude.ai/api/mcp/auth_callbacks',
      'http://127.1/cb',
      'http://127.0.0.2/cb',
      'http://0.0.0.0/cb',
      'https://localhost/cb',
      'https://127.0.0.1:8080/cb',
      'HTTP://localhost/cb',
      'http://LOCALHOST/cb',
      'http://localhost.evil.example/cb',
      'http://[::1]x/cb',
      'http://[0:0:0:0:0:0:0:1]/cb',
      'javascript:alert(1)',
      'com.example.app:/cb',
      '',
    ]) {
      expect(isAllowedRedirectUri(uri), uri).toBe(false);
    }
  });

  it('rejects every https URL other than the claude.ai callback', () => {
    fc.assert(
      fc.property(fc.webUrl({ validSchemes: ['https'], withQueryParameters: true }), (u) => {
        fc.pre(u !== CLAUDE_CALLBACK);
        expect(isAllowedRedirectUri(u)).toBe(false);
      }),
      RUNS,
    );
  });
});

describe('isMetadataDocumentUrlAllowed (013 AC6)', () => {
  it("accepts claude.ai's two client id URLs in every environment", () => {
    expect(CLAUDE_CIMD_CLIENT_IDS).toEqual([
      'https://claude.ai/oauth/mcp-oauth-client-metadata',
      'https://claude.ai/oauth/claude-code-client-metadata',
    ]);
    for (const env of ['production', 'preview', 'local'] as const) {
      expect(isMetadataDocumentUrlAllowed(CLAUDE_CIMD_CLIENT_ID, env)).toBe(true);
      expect(isMetadataDocumentUrlAllowed(CLAUDE_CODE_CIMD_CLIENT_ID, env)).toBe(true);
    }
  });

  it('accepts nothing else outside local, not even another claude.ai path', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.webUrl({ validSchemes: ['https'], withQueryParameters: true }),
          fc.webPath().map((p) => `https://claude.ai${p}`),
          fc
            .constantFrom(...CLAUDE_CIMD_CLIENT_IDS)
            .chain((id) =>
              fc.constantFrom(
                `${id}/`,
                `${id}?x=1`,
                `${id}x`,
                id.toUpperCase(),
                id.replace('https://claude.ai', 'https://CLAUDE.ai'),
                id.replace('https://claude.ai', 'https://claude.ai:443'),
                id.replace('/oauth/', '/oauth/./'),
                id.replace('/oauth/', '/x/../oauth/'),
              ),
            ),
        ),
        fc.constantFrom<'production' | 'preview'>('production', 'preview'),
        (u, env) => {
          fc.pre(!CLAUDE_CIMD_CLIENT_IDS.includes(u));
          expect(isMetadataDocumentUrlAllowed(u, env)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it('accepts any public https URL with a path locally', () => {
    expect(isMetadataDocumentUrlAllowed('https://client.example/metadata.json', 'local')).toBe(
      true,
    );
  });

  it('rejects non-https, credentials, fragments, root paths and non-public hosts', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'production' | 'preview' | 'local'>('production', 'preview', 'local'),
        fc.constantFrom(
          'http://claude.ai/oauth/x',
          'https://user@claude.ai/oauth/x',
          'https://u:p@claude.ai/oauth/x',
          'https://claude.ai/oauth/x#frag',
          'https://claude.ai/',
          'https://claude.ai',
          'https://localhost/oauth/x',
          'https://127.0.0.1/oauth/x',
          'https://[::1]/oauth/x',
          'https://10.0.0.1/oauth/x',
          'ftp://claude.ai/oauth/x',
          'not a url',
        ),
        (env, u) => {
          expect(isMetadataDocumentUrlAllowed(u, env)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it('rejects lookalike hosts and a non-default port outside local', () => {
    for (const u of ['https://claude.ai.evil.com/oauth/x', 'https://evilclaude.ai/oauth/x']) {
      expect(isMetadataDocumentUrlAllowed(u, 'production'), u).toBe(false);
    }
    expect(isMetadataDocumentUrlAllowed('https://claude.ai:8443/oauth/x', 'production')).toBe(
      false,
    );
  });
});

describe('withConsentPrompt (ADR-061)', () => {
  it('always asks for consent and never passes prompt=none through', () => {
    for (const [input, prompt] of [
      ['client_id=x', 'consent'],
      ['client_id=x&prompt=none', 'consent'],
      ['client_id=x&prompt=login', 'login consent'],
      ['client_id=x&prompt=consent', 'consent'],
      ['client_id=x&prompt=none%20login', 'login consent'],
    ] as const) {
      const out = new URLSearchParams(withConsentPrompt(input));
      expect(out.get('prompt'), input).toBe(prompt);
      expect(out.get('client_id')).toBe('x');
    }
  });

  it('property: keeps every other parameter and always ends with consent and without none', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.stringMatching(/^[a-z_]{1,10}$/), fc.string({ maxLength: 20 })),
        (params) => {
          const input = new URLSearchParams(params);
          const out = new URLSearchParams(withConsentPrompt(input.toString()));
          const prompts = (out.get('prompt') ?? '').split(' ');
          expect(prompts).toContain('consent');
          expect(prompts).not.toContain('none');
          for (const [k, v] of Object.entries(params))
            if (k !== 'prompt') expect(out.get(k)).toBe(v);
        },
      ),
      RUNS,
    );
  });
});

describe('withDefaultResource (ADR-061)', () => {
  const MCP = 'https://prato.example/mcp';

  it('adds the MCP resource when absent and keeps one that is present', () => {
    expect(new URLSearchParams(withDefaultResource('client_id=x', MCP)).get('resource')).toBe(MCP);
    const other = 'https://prato.example/other';
    const kept = new URLSearchParams(
      withDefaultResource(`client_id=x&resource=${encodeURIComponent(other)}`, MCP),
    );
    expect(kept.getAll('resource')).toEqual([other]);
    expect(kept.get('client_id')).toBe('x');
  });

  it('property: always ends with at least one resource and keeps every other parameter', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.stringMatching(/^[a-z_]{1,10}$/), fc.string({ maxLength: 20 })),
        (params) => {
          const out = new URLSearchParams(
            withDefaultResource(new URLSearchParams(params).toString(), MCP),
          );
          expect(out.getAll('resource').length).toBeGreaterThan(0);
          for (const [k, v] of Object.entries(params)) {
            if (k !== 'resource') expect(out.get(k)).toBe(v);
          }
          if (!('resource' in params)) expect(out.get('resource')).toBe(MCP);
        },
      ),
      RUNS,
    );
  });
});

describe('flooredCacheHeaders (013 AC6, ADR-061)', () => {
  const floor = (h: Record<string, string>) => flooredCacheHeaders(new Headers(h), 300);

  it.each([
    [{ 'cache-control': 'no-store' }, 'max-age=300'],
    [{ 'cache-control': 'no-cache' }, 'max-age=300'],
    [{ 'cache-control': 'private, max-age=900' }, 'max-age=300'],
    [{ 'cache-control': 'max-age=0' }, 'max-age=300'],
    [{ 'cache-control': 'max-age=abc' }, 'max-age=300'],
    [{}, 'max-age=300'],
    [{ 'cache-control': 'max-age=900' }, 'max-age=900'],
    [{ 'cache-control': 'max-age=900', age: '800' }, 'max-age=300'],
    [{ 'cache-control': 'public, s-maxage=1200, max-age=60' }, 'max-age=1200'],
  ])('%o gives %s', (headers, expected) => {
    expect(floor(headers).get('cache-control')).toBe(expected);
  });

  it('drops age, date, expires and vary: *, and keeps validators and other headers', () => {
    const out = floor({
      'cache-control': 'max-age=0',
      age: '5',
      date: 'Sun, 01 Mar 2026 09:00:00 GMT',
      expires: 'Sun, 01 Mar 2026 09:00:00 GMT',
      vary: 'accept, *',
      etag: '"v1"',
      'last-modified': 'Sun, 01 Mar 2026 08:00:00 GMT',
      'content-type': 'application/json',
    });
    expect([...out.keys()].sort()).toEqual([
      'cache-control',
      'content-type',
      'etag',
      'last-modified',
    ]);
    expect(floor({ vary: 'accept' }).get('vary')).toBe('accept');
  });
});

describe('withPinnedCacheFloor (013 AC6, ADR-061)', () => {
  const serve = (status: number, init: ResponseInit & { redirected?: boolean } = {}) => {
    const res = new Response(status === 304 ? null : '{"a":1}', {
      status,
      headers: { 'cache-control': 'no-store', ...(init.headers as Record<string, string>) },
    });
    if (init.redirected) Object.defineProperty(res, 'redirected', { value: true });
    return () => res;
  };
  const wrap = (f: ReturnType<typeof serve>) =>
    withPinnedCacheFloor(f, [CLAUDE_CIMD_CLIENT_ID], 300);

  it('floors a pinned 200 and 304, body and status intact', async () => {
    const ok = await wrap(serve(200))(CLAUDE_CIMD_CLIENT_ID);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('max-age=300');
    expect(await ok.text()).toBe('{"a":1}');
    const nm = await wrap(serve(304, { headers: { etag: '"v1"' } }))(CLAUDE_CIMD_CLIENT_ID);
    expect(nm.status).toBe(304);
    expect(nm.headers.get('cache-control')).toBe('max-age=300');
    expect(nm.headers.get('etag')).toBe('"v1"');
  });

  it('passes errors, redirects and other URLs through untouched', async () => {
    for (const [f, url] of [
      [serve(404), CLAUDE_CIMD_CLIENT_ID],
      [serve(503), CLAUDE_CIMD_CLIENT_ID],
      [serve(200, { redirected: true }), CLAUDE_CIMD_CLIENT_ID],
      [serve(200), CLAUDE_CODE_CIMD_CLIENT_ID],
      [serve(200), 'https://claude.ai/x'],
    ] as const) {
      const res = await wrap(f)(url);
      expect(res).toBe(f());
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });
});
