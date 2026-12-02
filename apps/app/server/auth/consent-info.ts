/**
 * What the consent screen may show about an authorization request (spec 013a). Only data from a
 * verified signed query and the stored client is used: the client's host (its metadata URL host
 * for CIMD, its first redirect URI host for DCR), its plain-text name, where the code goes, and
 * the requested Prato scopes. No `logo_uri`, client URI or user data ever leaves here.
 */
import { hasUnsafeNameChars } from '../http/text.ts';
import { MAX_CLIENT_NAME_LENGTH } from './http.ts';
import {
  CLAUDE_CIMD_CLIENT_IDS,
  isAllowedRedirectUri,
  isLoopbackRedirectUri,
} from './oauth-policy.ts';

export interface ConsentInfo {
  client: { host: string; name: string | null; known: boolean };
  redirectHost: string;
  loopback: boolean;
  scopes: string[];
}

/** The stored client fields the consent screen needs (`server/db/oauth-clients.ts`). */
export interface ConsentClient {
  clientId: string;
  name: string | null;
  redirectUris: readonly string[];
  disabled: boolean;
}

/** A signed authorize query is a few hundred bytes; anything this long is not one. */
export const MAX_CONSENT_QUERY_LENGTH = 4096;

const SCOPES: readonly string[] = ['prato', 'offline_access'];

function host(uri: string | undefined): string | null {
  if (uri === undefined) return null;
  try {
    const h = new URL(uri).host;
    return h === '' ? null : h;
  } catch {
    return null;
  }
}

function plainName(name: string | null): string | null {
  const trimmed = name?.trim() ?? '';
  if (trimmed === '' || hasUnsafeNameChars(trimmed)) return null;
  return Array.from(trimmed).slice(0, MAX_CLIENT_NAME_LENGTH).join('');
}

/**
 * Pure: the consent info for a verified query and its stored client, or null when the request
 * cannot be shown (no client, a disabled or mismatched client, a redirect outside AC5's policy).
 */
export function buildConsentInfo(
  query: URLSearchParams,
  client: ConsentClient | null,
): ConsentInfo | null {
  const clientId = query.get('client_id') ?? '';
  const redirectUri = query.get('redirect_uri') ?? '';
  if (clientId === '' || !client || client.disabled || client.clientId !== clientId) return null;
  if (!isAllowedRedirectUri(redirectUri)) return null;
  const known = CLAUDE_CIMD_CLIENT_IDS.includes(clientId);
  const clientHost = clientId.startsWith('https://')
    ? host(clientId)
    : host(client.redirectUris[0]);
  const redirectHost = host(redirectUri);
  if (clientHost === null || redirectHost === null) return null;
  const requested = (query.get('scope') ?? '').split(' ');
  return {
    client: { host: clientHost, name: plainName(client.name), known },
    redirectHost,
    loopback: isLoopbackRedirectUri(redirectUri),
    scopes: SCOPES.filter((s) => requested.includes(s)),
  };
}

export interface ConsentInfoDeps {
  /** `verifyOAuthQueryParams` with the Better Auth secret: signature and expiry. */
  verify: (query: string) => Promise<boolean>;
  findClient: (clientId: string) => Promise<ConsentClient | null>;
}

/** Verifies `query` (the raw search string without `?`), then reads its client once. */
export async function readConsentInfo(
  query: string,
  deps: ConsentInfoDeps,
): Promise<ConsentInfo | null> {
  if (query === '' || query.length > MAX_CONSENT_QUERY_LENGTH) return null;
  if (!(await deps.verify(query))) return null;
  const params = new URLSearchParams(query);
  const clientId = params.get('client_id');
  if (!clientId) return null;
  return buildConsentInfo(params, await deps.findClient(clientId));
}
