/**
 * Pure OAuth client policies (spec 013, AC5–AC6): which redirect URIs a client may use, and which
 * Client ID Metadata Document URLs Prato will fetch. Both match the raw string, so URL
 * normalization (`127.1` → `127.0.0.1`, uppercase hosts, default ports) cannot widen them.
 */
import type { AuthEnvironment } from './config.ts';

/** claude.ai's connector callback (web and mobile). */
export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/**
 * The only Client ID Metadata Document URLs Prato fetches outside local development (ADR-061),
 * matched exactly. Each document's own `client_id` equals its URL.
 * - Claude (claude.ai web, desktop and mobile): redirect = `CLAUDE_CALLBACK`. Not named in the
 *   connector docs; confirmed by fetching it (2026-12).
 * - Claude Code: loopback redirects; linked from https://claude.com/docs/connectors/building/authentication.
 * If claude.ai moves its client, `cimd_host_rejected` logs name the host; amend ADR-061.
 */
export const CLAUDE_CIMD_CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
export const CLAUDE_CODE_CIMD_CLIENT_ID = 'https://claude.ai/oauth/claude-code-client-metadata';
export const CLAUDE_CIMD_CLIENT_IDS: readonly string[] = [
  CLAUDE_CIMD_CLIENT_ID,
  CLAUDE_CODE_CIMD_CLIENT_ID,
];

/** `http://` + loopback host + optional port + optional path; no query, fragment or userinfo. */
const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(\/[^?#\s\\]*)?$/;

/**
 * True iff `uri` is exactly claude.ai's callback, or an `http://` loopback URI (`localhost`,
 * `127.0.0.1`, `[::1]`) with any port and path and no query, fragment or credentials.
 */
export function isAllowedRedirectUri(uri: string): boolean {
  if (uri === CLAUDE_CALLBACK) return true;
  const m = LOOPBACK.exec(uri);
  if (!m) return false;
  const port = m[1];
  if (port === undefined) return true;
  const n = Number(port);
  return n >= 1 && n <= 65535;
}

/** An allowed redirect that hands the code to a program on this device (013a's warning). */
export function isLoopbackRedirectUri(uri: string): boolean {
  return uri !== CLAUDE_CALLBACK && isAllowedRedirectUri(uri);
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * CIMD fetch policy. Always: HTTPS, no credentials, no fragment, a non-root path, and a DNS host
 * (never `localhost` or an IP literal). Outside local, the URL must be exactly one of
 * `CLAUDE_CIMD_CLIENT_IDS`, so an anonymous caller can never make Prato fetch any other URL (or
 * spend `@better-auth/cimd`'s per-origin fetch budget on one). The SSRF-safe transport
 * (`@better-auth/cimd/node`) still checks every DNS answer.
 */
export function isMetadataDocumentUrlAllowed(raw: string, environment: AuthEnvironment): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '' || raw.includes('#')) return false;
  if (url.pathname === '/' || url.pathname === '') return false;
  const host = url.hostname;
  if (host === 'localhost' || host.startsWith('[') || IPV4.test(host)) return false;
  if (environment === 'local') return host.includes('.');
  return CLAUDE_CIMD_CLIENT_IDS.includes(raw);
}

/** Host of a client-id URL for logs (never the path or query); `invalid` when unparsable. */
export function urlHost(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return 'invalid';
  }
}

/**
 * Consent on every authorization (ADR-061): returns `search` with `prompt` forced to include
 * `consent` (and never `none`). claude.ai's CIMD client id is shared by every claude.ai user, so a
 * remembered consent would let anyone who sends a member an authorize link get a code for that
 * member's account without seeing the consent screen and its warning copy.
 */
export function withConsentPrompt(search: string): string {
  const q = new URLSearchParams(search);
  const prompts = new Set((q.get('prompt') ?? '').split(' ').filter((p) => p !== ''));
  prompts.delete('none');
  prompts.add('consent');
  q.set('prompt', [...prompts].join(' '));
  return q.toString();
}

/**
 * RFC 8707 resource on every authorization (ADR-061): returns `search` with `resource` set to the
 * MCP URL when the client sent none. The stored code and refresh token then carry it, so every
 * token is an audience-bound JWT and no opaque access token (an `oauth_access_token` row) is ever
 * issued. A `resource` that is present is left as is (a wrong one gets `invalid_target`).
 */
export function withDefaultResource(search: string, resource: string): string {
  const q = new URLSearchParams(search);
  if (q.getAll('resource').length === 0) q.set('resource', resource);
  return q.toString();
}
