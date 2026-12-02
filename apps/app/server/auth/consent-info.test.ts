import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildConsentInfo,
  type ConsentClient,
  MAX_CONSENT_QUERY_LENGTH,
  readConsentInfo,
} from './consent-info.ts';
import {
  CLAUDE_CALLBACK,
  CLAUDE_CIMD_CLIENT_ID,
  CLAUDE_CODE_CIMD_CLIENT_ID,
  isLoopbackRedirectUri,
} from './oauth-policy.ts';

const RUNS = { seed: 2013, numRuns: 200 };

function query(params: Record<string, string>): URLSearchParams {
  return new URLSearchParams(params);
}

const cimdClient: ConsentClient = { clientId: CLAUDE_CIMD_CLIENT_ID, disabled: false };
const dcrClient: ConsentClient = { clientId: 'abc123', disabled: false };

describe('isLoopbackRedirectUri', () => {
  it('is true only for allowed http loopback URIs', () => {
    expect(isLoopbackRedirectUri('http://127.0.0.1:51234/callback')).toBe(true);
    expect(isLoopbackRedirectUri('http://localhost/cb')).toBe(true);
    expect(isLoopbackRedirectUri('http://[::1]:9/x')).toBe(true);
    expect(isLoopbackRedirectUri(CLAUDE_CALLBACK)).toBe(false);
    expect(isLoopbackRedirectUri('https://localhost/cb')).toBe(false);
    expect(isLoopbackRedirectUri('http://127.0.0.1/cb?x=1')).toBe(false);
  });
});

describe('buildConsentInfo (013a)', () => {
  it('claude.ai CIMD client with its callback: claude, no loopback', () => {
    const info = buildConsentInfo(
      query({
        client_id: CLAUDE_CIMD_CLIENT_ID,
        redirect_uri: CLAUDE_CALLBACK,
        scope: 'prato offline_access',
      }),
      cimdClient,
    );
    expect(info).toEqual({
      client: 'claude',
      redirectHost: 'claude.ai',
      loopback: false,
      scopes: ['prato', 'offline_access'],
    });
  });

  it('a pinned id with a loopback redirect is claudeLocal, never the trusted web label', () => {
    for (const id of [CLAUDE_CODE_CIMD_CLIENT_ID, CLAUDE_CIMD_CLIENT_ID]) {
      const info = buildConsentInfo(
        query({ client_id: id, redirect_uri: 'http://localhost:33418/callback', scope: 'prato' }),
        { clientId: id, disabled: false },
      );
      expect(info?.client).toBe('claudeLocal');
      expect(info?.loopback).toBe(true);
      expect(info?.redirectHost).toBe('localhost:33418');
    }
  });

  it('Claude Code (pinned) with claude.ai callback is claude', () => {
    const info = buildConsentInfo(
      query({ client_id: CLAUDE_CODE_CIMD_CLIENT_ID, redirect_uri: CLAUDE_CALLBACK }),
      { clientId: CLAUDE_CODE_CIMD_CLIENT_ID, disabled: false },
    );
    expect(info?.client).toBe('claude');
  });

  it('a local, unpinned CIMD client on a claude.ai-like host is unverified', () => {
    const id = 'https://claude.ai.example/meta.json';
    const info = buildConsentInfo(
      query({ client_id: id, redirect_uri: CLAUDE_CALLBACK, scope: 'prato' }),
      { clientId: id, disabled: false },
    );
    expect(info?.client).toBe('unverified');
  });

  it('DCR client: unverified, redirect host from the signed query, loopback flagged', () => {
    const info = buildConsentInfo(
      query({
        client_id: 'abc123',
        redirect_uri: 'http://127.0.0.1:51234/callback',
        scope: 'prato offline_access',
      }),
      dcrClient,
    );
    expect(info).toEqual({
      client: 'unverified',
      redirectHost: '127.0.0.1:51234',
      loopback: true,
      scopes: ['prato', 'offline_access'],
    });
  });

  it('S2 regression: a DCR client using claude.ai callback is still unverified', () => {
    // Registered with ["https://claude.ai/api/mcp/auth_callback", "http://127.0.0.1/callback"]
    // and client_name "Claude (claude.ai)": neither the list nor the name reaches the screen.
    const info = buildConsentInfo(
      query({ client_id: 'abc123', redirect_uri: CLAUDE_CALLBACK, scope: 'prato' }),
      dcrClient,
    );
    expect(info?.client).toBe('unverified');
    expect(JSON.stringify(info)).not.toMatch(/Claude|«/);
  });

  it('drops unknown scopes', () => {
    const q = query({
      client_id: 'abc123',
      redirect_uri: 'http://127.0.0.1/cb',
      scope: 'openid prato',
    });
    expect(buildConsentInfo(q, dcrClient)?.scopes).toEqual(['prato']);
  });

  it('is null for a missing, disabled or mismatched client, or a disallowed redirect', () => {
    const q = query({ client_id: 'abc123', redirect_uri: 'http://127.0.0.1/cb', scope: 'prato' });
    expect(buildConsentInfo(q, null)).toBeNull();
    expect(buildConsentInfo(q, { ...dcrClient, disabled: true })).toBeNull();
    expect(buildConsentInfo(q, { ...dcrClient, clientId: 'other' })).toBeNull();
    for (const redirect of ['https://evil.example/cb', '', 'http://127.0.0.1/cb?x=1']) {
      expect(
        buildConsentInfo(query({ client_id: 'abc123', redirect_uri: redirect }), dcrClient),
      ).toBeNull();
    }
    expect(buildConsentInfo(query({ redirect_uri: 'http://127.0.0.1/cb' }), dcrClient)).toBeNull();
  });

  it('property: fixed shape; only pinned ids are ever labelled Claude', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 40 }),
          fc.constantFrom(CLAUDE_CIMD_CLIENT_ID, CLAUDE_CODE_CIMD_CLIENT_ID),
        ),
        fc.constantFrom(CLAUDE_CALLBACK, 'http://localhost:8080/cb', 'http://[::1]/x'),
        fc.string({ maxLength: 40 }),
        (clientId, redirect, scope) => {
          const info = buildConsentInfo(
            query({ client_id: clientId, redirect_uri: redirect, scope }),
            { clientId, disabled: false },
          );
          if (clientId === '') {
            expect(info).toBeNull();
            return;
          }
          expect(info).not.toBeNull();
          expect(Object.keys(info ?? {}).sort()).toEqual([
            'client',
            'loopback',
            'redirectHost',
            'scopes',
          ]);
          const pinned = [CLAUDE_CIMD_CLIENT_ID, CLAUDE_CODE_CIMD_CLIENT_ID].includes(clientId);
          if (!pinned) expect(info?.client).toBe('unverified');
          if (info?.client === 'claude') expect(redirect).toBe(CLAUDE_CALLBACK);
          for (const s of info?.scopes ?? []) expect(['prato', 'offline_access']).toContain(s);
        },
      ),
      RUNS,
    );
  });
});

describe('readConsentInfo', () => {
  const signed = 'client_id=abc123&redirect_uri=http%3A%2F%2F127.0.0.1%2Fcb&scope=prato&sig=x';

  it('verifies the signature before reading the client', async () => {
    const reads: string[] = [];
    const info = await readConsentInfo(signed, {
      verify: () => Promise.resolve(false),
      findClient: (id) => {
        reads.push(id);
        return Promise.resolve(dcrClient);
      },
    });
    expect(info).toBeNull();
    expect(reads).toEqual([]);
  });

  it('reads the signed client once and builds the info', async () => {
    const reads: string[] = [];
    const info = await readConsentInfo(signed, {
      verify: (q) => Promise.resolve(q === signed),
      findClient: (id) => {
        reads.push(id);
        return Promise.resolve(dcrClient);
      },
    });
    expect(reads).toEqual(['abc123']);
    expect(info?.client).toBe('unverified');
  });

  it('rejects an empty or oversized query without verifying it', async () => {
    let verified = 0;
    const deps = {
      verify: () => {
        verified++;
        return Promise.resolve(true);
      },
      findClient: () => Promise.resolve(dcrClient),
    };
    expect(await readConsentInfo('', deps)).toBeNull();
    expect(
      await readConsentInfo(`${signed}&p=${'x'.repeat(MAX_CONSENT_QUERY_LENGTH)}`, deps),
    ).toBeNull();
    expect(verified).toBe(0);
  });
});
