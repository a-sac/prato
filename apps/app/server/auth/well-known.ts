/**
 * OAuth discovery (spec 013, AC2–AC4): RFC 8414 authorization-server metadata for the issuer
 * `<baseURL>/api/auth`, and RFC 9728 protected-resource metadata for `<baseURL>/mcp`. Both bodies
 * are pure functions of the static config, so discovery never touches the database (claude.ai
 * gives up after 10 s, and Neon can be cold). A parity test pins them to Better Auth's own
 * metadata. Every other `/.well-known/*` path is a JSON 404 (no OIDC discovery).
 */
import { Hono } from 'hono';
import { mcpResource, OAUTH_SCOPES, oauthIssuer } from './auth.ts';
import type { AuthConfig } from './config.ts';

/** Discovery documents are public and identical for every caller. */
export const METADATA_CACHE_CONTROL = 'public, max-age=300';

export const AS_METADATA_PATH = '/.well-known/oauth-authorization-server/api/auth';
export const PR_METADATA_PATHS = [
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
] as const;

export function authorizationServerMetadata(config: Pick<AuthConfig, 'baseURL'>) {
  const issuer = oauthIssuer(config);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth2/authorize`,
    token_endpoint: `${issuer}/oauth2/token`,
    registration_endpoint: `${issuer}/oauth2/register`,
    revocation_endpoint: `${issuer}/oauth2/revoke`,
    jwks_uri: `${issuer}/jwks`,
    scopes_supported: [...OAUTH_SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export function protectedResourceMetadata(config: Pick<AuthConfig, 'baseURL'>) {
  return {
    resource: mcpResource(config),
    authorization_servers: [oauthIssuer(config)],
    scopes_supported: OAUTH_SCOPES.filter((s) => s !== 'offline_access'),
    bearer_methods_supported: ['header'],
    resource_name: 'Prato',
  };
}

function json(body: unknown, status: number, cache: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': cache },
  });
}

/**
 * The `/.well-known` sub-app (mount with `root.route('/.well-known', wellKnownRoutes(config))`).
 * With auth unconfigured every path is a 404: there is no authorization server to describe.
 */
export function wellKnownRoutes(config: AuthConfig | null): Hono {
  const app = new Hono();
  if (config) {
    const as = authorizationServerMetadata(config);
    const pr = protectedResourceMetadata(config);
    app.get(AS_METADATA_PATH.slice('/.well-known'.length), () =>
      json(as, 200, METADATA_CACHE_CONTROL),
    );
    for (const p of PR_METADATA_PATHS) {
      app.get(p.slice('/.well-known'.length), () => json(pr, 200, METADATA_CACHE_CONTROL));
    }
  }
  app.all('*', () => json({ error: 'not_found' }, 404, 'no-store'));
  return app;
}
