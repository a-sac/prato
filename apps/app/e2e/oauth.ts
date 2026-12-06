import { createHash, randomBytes } from 'node:crypto';
import type { PlaywrightWorkerArgs } from '@playwright/test';
import { expect } from './fixtures.ts';

// Shared by the OAuth e2e specs (013a consent, 014 connector guide): a DCR test client that uses
// claude.ai's callback. Nothing here reaches claude.ai.

export const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/**
 * Registers like a real DCR client: server to server, with no cookies and no `Origin` (the test's
 * `request` carries A's session, and Better Auth rejects a cookie without an `Origin`). Keeps the
 * test's own client IP header.
 */
export async function registerClient({
  playwright,
  baseURL,
  extraHTTPHeaders,
}: {
  playwright: PlaywrightWorkerArgs['playwright'];
  baseURL: string | undefined;
  extraHTTPHeaders: Record<string, string> | undefined;
}): Promise<string> {
  const client = await playwright.request.newContext({
    // The test runner would otherwise apply the describe's `storageState` here too.
    storageState: { cookies: [], origins: [] },
    ...(baseURL ? { baseURL } : {}),
    ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
  });
  const res = await client.post('/api/auth/oauth2/register', {
    data: {
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      client_name: 'Cliente e2e',
    },
  });
  expect(res.status()).toBe(201);
  const { client_id } = (await res.json()) as { client_id: string };
  await client.dispose();
  return client_id;
}

export function authorizePath(clientId: string, redirectUri = CALLBACK): string {
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state: 'estado-e2e',
    scope: 'prato offline_access',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return `/api/auth/oauth2/authorize?${q.toString()}`;
}
