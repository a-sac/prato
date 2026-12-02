/**
 * What the consent screen may show about an authorization request (spec 013a). Only data from a
 * verified signed query and the stored client is used: which kind of client this is, where the
 * code goes, and the requested Prato scopes. Only the pinned Claude CIMD ids are ever labelled as
 * Claude; every other client (DCR, or an unpinned local CIMD) is "unverified", and its registered
 * name, redirect list, logo and client URI never reach the screen (a self-registered client could
 * otherwise list claude.ai's callback first or call itself "Claude (claude.ai)"). No user data.
 */
import {
  CLAUDE_CIMD_CLIENT_IDS,
  isAllowedRedirectUri,
  isLoopbackRedirectUri,
} from './oauth-policy.ts';

/**
 * `claude`: a pinned Claude CIMD id with claude.ai's callback. `claudeLocal`: a pinned id with a
 * loopback redirect (Claude Code, or a local program using its id). `unverified`: anything else.
 */
export type ConsentClientKind = 'claude' | 'claudeLocal' | 'unverified';

export interface ConsentInfo {
  client: ConsentClientKind;
  redirectHost: string;
  loopback: boolean;
  scopes: string[];
}

/** The stored client fields the consent screen needs (`server/db/oauth-clients.ts`). */
export interface ConsentClient {
  clientId: string;
  disabled: boolean;
}

/** A signed authorize query is a few hundred bytes; anything this long is not one. */
export const MAX_CONSENT_QUERY_LENGTH = 4096;

const SCOPES: readonly string[] = ['prato', 'offline_access'];

function host(uri: string): string | null {
  try {
    const h = new URL(uri).host;
    return h === '' ? null : h;
  } catch {
    return null;
  }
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
  const redirectHost = host(redirectUri);
  if (redirectHost === null) return null;
  const loopback = isLoopbackRedirectUri(redirectUri);
  const pinned = CLAUDE_CIMD_CLIENT_IDS.includes(clientId);
  const kind: ConsentClientKind = !pinned ? 'unverified' : loopback ? 'claudeLocal' : 'claude';
  const requested = (query.get('scope') ?? '').split(' ');
  return {
    client: kind,
    redirectHost,
    loopback,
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
