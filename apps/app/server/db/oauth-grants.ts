/**
 * Claude connections (spec 013c). Trusted zone: binds the OAuth grant tables to one session user
 * and is exposed to routes only as `c.var.grants`. A connection is one consent row; revoking it
 * deletes the consent(s) for that user and client and their refresh and opaque access tokens in
 * one transaction, so 013b's grant gate rejects the client's unexpired JWTs at once and the next
 * refresh is `invalid_grant` (an unknown token, so never Better Auth's reuse family teardown). It also deletes the user's unexchanged authorization codes
 * for those clients, so a code issued before the revoke cannot mint new tokens. Never reads or
 * writes another user's rows. Logs nothing.
 */
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, like, lt, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  auth_verification,
  oauth_access_token,
  oauth_client,
  oauth_consent,
  oauth_refresh_token,
} from './schema.ts';
import type { Db } from './types.ts';
import type { ConsentClientKind } from '../auth/consent-info.ts';
import { CLAUDE_CIMD_CLIENT_ID, CLAUDE_CODE_CIMD_CLIENT_ID } from '../auth/oauth-policy.ts';

export interface ClaudeConnection {
  /** The consent id: opaque, and unique to this user. */
  id: string;
  /**
   * Verified label (ADR-064's rule): only the pinned Claude CIMD ids are `claude` (web, desktop,
   * mobile) or `claudeLocal` (Claude Code); every other client is `unverified`, whatever its
   * self-declared name or redirect host.
   */
  client: ConsentClientKind;
  /** The `client_id` URL host (CIMD) or the first redirect URI host (DCR); null if unparsable. */
  clientHost: string | null;
  /** The client's self-declared name: unverified, never a label on its own. */
  clientName: string | null;
  /** ISO 8601: when the user granted this connection. */
  since: string;
}

export interface Grants {
  list(): Promise<ClaudeConnection[]>;
  /**
   * Revokes the connection `id` (false if it is not one of this user's), or every connection of
   * this user when `id` is undefined (always true, idempotent).
   */
  revoke(id?: string): Promise<boolean>;
}

export type GrantsBinder = (userId: string) => Grants;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hostOf(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/** CIMD clients are identified by their HTTPS metadata URL; DCR clients by an opaque id. */
export function clientHost(clientId: string, redirectUris: readonly string[]): string | null {
  return clientId.startsWith('https://') ? hostOf(clientId) : hostOf(redirectUris[0]);
}

export function connectionClient(clientId: string): ConsentClientKind {
  if (clientId === CLAUDE_CIMD_CLIENT_ID) return 'claude';
  if (clientId === CLAUDE_CODE_CIMD_CLIENT_ID) return 'claudeLocal';
  return 'unverified';
}

function isCodeFor(value: string, userId: string, clients: readonly string[] | null): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return false;
  }
  if (typeof parsed !== 'object' || parsed === null) return false;
  const code = parsed as {
    type?: unknown;
    userId?: unknown;
    query?: { client_id?: unknown } | null;
  };
  if (code.type !== 'authorization_code' || code.userId !== userId) return false;
  if (clients === null) return true;
  const clientId = code.query?.client_id;
  return typeof clientId === 'string' && clients.includes(clientId);
}

export function grantsFor(db: Db): GrantsBinder {
  return (userId) => ({
    async list() {
      const rows = await db
        .select({
          id: oauth_consent.id,
          clientId: oauth_client.clientId,
          name: oauth_client.name,
          redirectUris: oauth_client.redirectUris,
          createdAt: oauth_consent.createdAt,
        })
        .from(oauth_consent)
        .innerJoin(oauth_client, eq(oauth_client.clientId, oauth_consent.clientId))
        .where(eq(oauth_consent.userId, userId))
        .orderBy(asc(oauth_consent.createdAt), asc(oauth_consent.id));
      return rows.map((r) => ({
        id: r.id,
        client: connectionClient(r.clientId),
        clientHost: clientHost(r.clientId, r.redirectUris),
        clientName: r.name,
        since: r.createdAt.toISOString(),
      }));
    },

    async revoke(id) {
      if (id !== undefined && !UUID.test(id)) return false;
      return db.transaction(async (tx) => {
        let clients: string[] | null = null;
        if (id !== undefined) {
          const [row] = await tx
            .select({ clientId: oauth_consent.clientId })
            .from(oauth_consent)
            .where(and(eq(oauth_consent.id, id), eq(oauth_consent.userId, userId)))
            .limit(1);
          if (!row) return false;
          clients = [row.clientId];
        }
        const forClients = (column: AnyPgColumn) =>
          clients ? inArray(column, clients) : undefined;
        await tx
          .delete(oauth_consent)
          .where(and(eq(oauth_consent.userId, userId), forClients(oauth_consent.clientId)));
        // Delete, never flag: Better Auth treats a replayed `revoked` refresh token as reuse and
        // tears down the whole (user, client) family, including a later reconnect's tokens. An
        // unknown token is plain `invalid_grant`. Access tokens first (they reference refreshes).
        for (const table of [oauth_access_token, oauth_refresh_token]) {
          await tx.delete(table).where(and(eq(table.userId, userId), forClients(table.clientId)));
        }
        // Better Auth's code grant never reads `oauth_consent`: drop the pending codes too. Their
        // value is Better Auth's JSON of the requester-controlled authorize query, so it is parsed
        // here, never cast to `jsonb` in SQL (one unparsable row, say a `\u0000` in `state`, would
        // abort the revoke); an unparsable row is skipped. Guarded by claude.contract.test.ts
        // ('a code issued before the revoke cannot be exchanged, …' and the NUL-state test).
        const pending = await tx
          .select({ id: auth_verification.id, value: auth_verification.value })
          .from(auth_verification)
          .where(like(auth_verification.value, '{"type":"authorization_code",%'));
        const codes = pending.filter((r) => isCodeFor(r.value, userId, clients)).map((r) => r.id);
        if (codes.length > 0) {
          await tx.delete(auth_verification).where(inArray(auth_verification.id, codes));
        }
        return true;
      });
    },
  });
}

/**
 * A token older than its (user, client) consent is an orphan: it outlived a revoke (an in-flight
 * code exchange or refresh rotation) and a reconnect must not revive it. Called after every
 * `/oauth2/consent`, so the reconnect's new consent deletes such tokens (deleted, not flagged, for
 * the same reason as in `revoke`) before its own code is issued. Tokens minted under a consent are never older than it (both are stored in whole
 * seconds, so the comparison is strict). Only this user's rows. Logs nothing.
 */
export async function revokeOrphanTokens(db: Db, userId: string): Promise<void> {
  for (const table of [oauth_access_token, oauth_refresh_token]) {
    await db
      .delete(table)
      .where(
        and(
          eq(table.userId, userId),
          sql`exists (select 1 from ${oauth_consent} where ${oauth_consent.userId} = ${userId} and ${oauth_consent.clientId} = ${table.clientId} and ${lt(table.createdAt, oauth_consent.createdAt)})`,
        ),
      );
  }
}

/** How Better Auth stores a refresh token (`storeTokens: "hashed"`, its default): SHA-256, base64url. */
export function storedRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

/**
 * The `/oauth2/token` refresh pre-check (013c). Better Auth's refresh grant never reads
 * `oauth_consent`, so a refresh token that outlived a revoke (an in-flight rotation) would keep
 * rotating. A known refresh token may rotate only while its (user, client) holds a consent that
 * includes `prato` and is no newer than the token (`created_at`, truncated to the second, like
 * 013b's grant gate): every token in the consent's rotation lineage is at least as new as it.
 * Otherwise the token (and, by cascade, its access tokens) is deleted, not flagged (see `revoke`),
 * and the caller answers `invalid_grant`. An unknown token is left to Better Auth. Logs nothing.
 */
export async function refreshGrantAllowed(db: Db, token: string): Promise<boolean> {
  const [row] = await db
    .select({
      id: oauth_refresh_token.id,
      userId: oauth_refresh_token.userId,
      clientId: oauth_refresh_token.clientId,
      createdAt: oauth_refresh_token.createdAt,
    })
    .from(oauth_refresh_token)
    .where(eq(oauth_refresh_token.token, storedRefreshToken(token)))
    .limit(1);
  if (row === undefined) return true;
  const [consent] = await db
    .select({ id: oauth_consent.id })
    .from(oauth_consent)
    .where(
      and(
        eq(oauth_consent.userId, row.userId),
        eq(oauth_consent.clientId, row.clientId),
        sql`'prato' = any(${oauth_consent.scopes})`,
        sql`date_trunc('second', ${oauth_consent.createdAt}) <= ${row.createdAt}`,
      ),
    )
    .limit(1);
  if (consent !== undefined) return true;
  await db.delete(oauth_refresh_token).where(eq(oauth_refresh_token.id, row.id));
  return false;
}
