/**
 * The `/mcp` grant check and per-user limit (spec 013b, ADR-061). Trusted zone: the MCP gate
 * (`server/auth/mcp-gate.ts`) calls these with verified token claims; nothing here reaches
 * `server/mcp/**`. Logs nothing.
 */
import { and, eq, sql } from 'drizzle-orm';
import { auth_rate_limit, auth_user, oauth_client, oauth_consent } from './auth-schema.ts';
import type { Db } from './types.ts';

/** The verified claims the grant check needs. */
export interface McpClaims {
  sub: string;
  azp: string;
  /** Seconds since the epoch. */
  iat: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The verified user id (`auth_user.id`, what the limit and scope are keyed on, never the raw token
 * `sub`) iff the token's user exists, is still allowlisted (`isAllowed(email)`), and holds a consent
 * for the token's client (`azp`), which is not disabled, that includes `prato` and is no newer than the token
 * (`created_at`, truncated to the second, ≤ `iat`). Deleting the consent (013c) therefore revokes
 * every access token at once, and a later reconnect never revives tokens issued before it. One
 * query.
 */
export async function resolveMcpPrincipal(
  db: Db,
  claims: McpClaims,
  isAllowed: (email: string) => boolean,
): Promise<string | null> {
  if (!UUID.test(claims.sub) || claims.azp === '' || !Number.isSafeInteger(claims.iat)) {
    return null;
  }
  const [row] = await db
    .select({ id: auth_user.id, email: auth_user.email })
    .from(auth_user)
    .innerJoin(oauth_consent, eq(oauth_consent.userId, auth_user.id))
    .innerJoin(oauth_client, eq(oauth_client.clientId, oauth_consent.clientId))
    .where(
      and(
        eq(auth_user.id, claims.sub),
        eq(oauth_consent.clientId, claims.azp),
        sql`${oauth_client.disabled} is not true`,
        sql`'prato' = any(${oauth_consent.scopes})`,
        sql`date_trunc('second', ${oauth_consent.createdAt}) <= to_timestamp(${claims.iat})`,
      ),
    )
    .limit(1);
  return row !== undefined && isAllowed(row.email) ? row.id : null;
}

/** Per-user `/mcp` limit (Claude's egress IPs are shared, so the limit is per user, not per IP). */
export const MCP_RATE_LIMIT = { windowS: 60, max: 60 } as const;

export type RateLimitResult = { ok: true } | { ok: false; retryAfterS: number };

/**
 * Counts one request under `key` in a fixed window, as one atomic upsert on `auth_rate_limit`
 * (`last_request` = the window start in ms). A row whose window has passed restarts at 1.
 */
export async function hitRateLimit(
  db: Db,
  key: string,
  nowMs: number,
  limit: { readonly windowS: number; readonly max: number },
): Promise<RateLimitResult> {
  const windowMs = limit.windowS * 1000;
  const expired = sql`${auth_rate_limit.lastRequest} <= ${nowMs - windowMs}`;
  const [row] = await db
    .insert(auth_rate_limit)
    .values({ key, count: 1, lastRequest: nowMs })
    .onConflictDoUpdate({
      target: auth_rate_limit.key,
      set: {
        count: sql`case when ${expired} then 1 else ${auth_rate_limit.count} + 1 end`,
        lastRequest: sql`case when ${expired} then ${nowMs} else ${auth_rate_limit.lastRequest} end`,
      },
    })
    .returning({ count: auth_rate_limit.count, start: auth_rate_limit.lastRequest });
  if (!row || row.count <= limit.max) return { ok: true };
  return { ok: false, retryAfterS: Math.max(1, Math.ceil((row.start + windowMs - nowMs) / 1000)) };
}

/** Counts one `/mcp` request for `userId` (key `mcp:<userId>`). */
export function hitMcpRateLimit(db: Db, userId: string, nowMs: number): Promise<RateLimitResult> {
  return hitRateLimit(db, `mcp:${userId}`, nowMs, MCP_RATE_LIMIT);
}

/** Per-person limit of `POST /api/shopping/ops` (key `shopping:<personId>`; spec 042b). */
export const SHOPPING_RATE_LIMIT = { windowS: 60, max: 120 } as const;

export function hitShoppingRateLimit(
  db: Db,
  personId: string,
  nowMs: number,
): Promise<RateLimitResult> {
  return hitRateLimit(db, `shopping:${personId}`, nowMs, SHOPPING_RATE_LIMIT);
}

/** Per-person limit of `GET /api/weeks/sample` (key `sample:<personId>`; spec 028g AC15). */
export const SAMPLE_RATE_LIMIT = { windowS: 60, max: 20 } as const;

export function hitSampleRateLimit(
  db: Db,
  personId: string,
  nowMs: number,
): Promise<RateLimitResult> {
  return hitRateLimit(db, `sample:${personId}`, nowMs, SAMPLE_RATE_LIMIT);
}
