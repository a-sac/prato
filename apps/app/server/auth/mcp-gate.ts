/**
 * The `/mcp` gate (spec 013b, ADR-061), run before the MCP SDK on every request:
 *  1. an untrusted `Origin` gives 403 (DNS rebinding; claude.ai calls server to server, no Origin);
 *  2. `requireMcpAuth` verifies the bearer JWT locally (signature, `iss`, `aud` = `<baseURL>/mcp`,
 *     `exp`, `azp`, scope `prato`), and Prato also requires the header `typ: at+jwt`;
 *  3. the grant check (`resolveMcpPrincipal`, one query): the user is allowlisted and still holds
 *     a consent for this client no newer than the token, so revocation is immediate;
 *  4. the per-user rate limit (before any other lookup, so rejected callers stop early).
 * It returns only a lazy, memoised resolver of the caller's `ScopedDb`, so `initialize` and
 * `tools/list` never pay for the scope query: no token, claim or `Db` reaches `server/mcp/**`.
 * Logs nothing but code-only internal errors.
 */
import { requireMcpAuth } from '@better-auth/mcp';
import type { McpClaims, RateLimitResult } from '../db/mcp-principal.ts';
import type { ScopedDb } from '../db/scoped.ts';
import { errorLogLine } from '../http/errors.ts';
import type { McpGate, McpGateResult } from '../mcp/routes.ts';
import { type Auth, mcpResource, oauthIssuer } from './auth.ts';
import type { AuthConfig } from './config.ts';

export interface McpGatePorts {
  principal: (claims: McpClaims) => Promise<boolean>;
  scope: (userId: string) => Promise<ScopedDb | null>;
  limit: (userId: string) => Promise<RateLimitResult>;
}

export const MCP_SCOPE = 'prato';
export const ACCESS_TOKEN_TYP = 'at+jwt';

function rpcError(status: number, message: string, headers: Record<string, string> = {}) {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }),
    {
      status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
    },
  );
}

/** RFC 6750 + RFC 9728 challenge, same shape as `requireMcpAuth`'s own. */
export function invalidTokenChallenge(config: Pick<AuthConfig, 'baseURL'>): Response {
  const metadata = `${config.baseURL}/.well-known/oauth-protected-resource/mcp`;
  return rpcError(401, 'invalid_token', {
    'www-authenticate': `Bearer error="invalid_token", resource_metadata="${metadata}", scope="${MCP_SCOPE}"`,
  });
}

/** The protected header of a compact JWS whose signature was already verified. */
function protectedHeader(token: string): Record<string, unknown> | null {
  const [head] = token.split('.');
  try {
    const parsed: unknown = JSON.parse(Buffer.from(head ?? '', 'base64url').toString('utf8'));
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function bearer(req: Request): string {
  const value = req.headers.get('authorization') ?? '';
  return /^Bearer\s+/i.test(value) ? value.replace(/^Bearer\s+/i, '').trim() : '';
}

/**
 * `requireMcpAuth`'s structural parameter type. Better Auth 1.7.29's `AuthContext` narrows
 * `options.verification` to a shape our instance's literal options do not match (a typing gap
 * only: the plugin reads `baseURL`, `getPlugin` and the adapter at runtime).
 */
type McpAuthTarget = Parameters<typeof requireMcpAuth>[0];

export function mcpGate(auth: Auth, config: AuthConfig, ports: McpGatePorts): McpGate {
  const target = auth as unknown as McpAuthTarget;
  const verify = (inner: (req: Request, claims: Record<string, unknown>) => Promise<Response>) =>
    requireMcpAuth(target, inner, {
      resource: mcpResource(config),
      issuer: oauthIssuer(config),
      requiredScopes: [MCP_SCOPE],
      challengeScopes: [MCP_SCOPE],
    });

  return async (req) => {
    const origin = req.headers.get('origin');
    if (origin !== null && !config.trustedOrigins.includes(origin)) {
      return { ok: false, res: rpcError(403, 'forbidden_origin') };
    }
    // `requireMcpAuth` answers with a Response; the verdict reached inside it is kept here.
    const passed: { verdict?: McpGateResult } = {};
    const PASSED = new Response(null, { status: 204 });
    try {
      const res = await verify(async (r, claims) => {
        const { sub, azp, iat } = claims;
        if (
          protectedHeader(bearer(r))?.typ !== ACCESS_TOKEN_TYP ||
          typeof sub !== 'string' ||
          typeof azp !== 'string' ||
          typeof iat !== 'number' ||
          !(await ports.principal({ sub, azp, iat }))
        ) {
          return invalidTokenChallenge(config);
        }
        const limited = await ports.limit(sub);
        if (!limited.ok) {
          return rpcError(429, 'rate_limited', { 'retry-after': String(limited.retryAfterS) });
        }
        let scoped: Promise<ScopedDb | null> | undefined;
        passed.verdict = { ok: true, sdb: () => (scoped ??= ports.scope(sub)) };
        return PASSED;
      })(req);
      if (res === PASSED && passed.verdict) return passed.verdict;
      return { ok: false, res };
    } catch (e) {
      console.error(errorLogLine(e));
      return { ok: false, res: rpcError(500, 'internal') };
    }
  };
}
