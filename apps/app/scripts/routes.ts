/**
 * Paths the API function serves, shared by the Vercel build output and the Vite dev server so the
 * two never route differently. Pure: no IO.
 */

/**
 * RFC 8414 / RFC 9728 discovery paths, routed to the function (013 AC4). OIDC discovery goes there
 * too so the function answers it with a JSON 404 instead of the SPA's 200 `index.html` (AC2).
 */
export const WELL_KNOWN_OAUTH_ROUTE =
  '^/\\.well-known/(?:oauth-(?:authorization-server|protected-resource)|openid-configuration)(?:/.*)?$';

export const API_ROUTE = '^/api(?:/.*)?$';

/** The MCP endpoint (013b): exactly `/mcp`, served by the same function. */
export const MCP_ROUTE = '^/mcp$';

/**
 * The dev server's `exclude`: every path the function does not serve stays with Vite. It is
 * matched against the request URL, query included, so each route also accepts a `?…` suffix.
 */
export function devServerExclude(): RegExp {
  const served = [API_ROUTE, WELL_KNOWN_OAUTH_ROUTE, MCP_ROUTE]
    .map((r) => `(?:${r.replace(/\$$/, '(?:\\?.*)?$')})`)
    .join('|');
  return new RegExp(`^(?!${served})`);
}
