/**
 * Claude connections (spec 013c). Trusted zone: binds the OAuth grant tables to one session user
 * and is exposed to routes only as `c.var.grants`. A connection is one consent row; revoking it
 * deletes the consent(s) for that user and client and revokes their refresh and opaque access
 * tokens in one transaction, so 013b's grant gate rejects the client's unexpired JWTs at once and
 * the next refresh is `invalid_grant`. It also deletes the user's unexchanged authorization codes
 * for those clients, so a code issued before the revoke cannot mint new tokens. Never reads or
 * writes another user's rows. Logs nothing.
 */
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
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

export function grantsFor(db: Db, clock: () => Date): GrantsBinder {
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
      const now = clock();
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
        await tx
          .update(oauth_refresh_token)
          .set({ revoked: now })
          .where(
            and(
              eq(oauth_refresh_token.userId, userId),
              isNull(oauth_refresh_token.revoked),
              forClients(oauth_refresh_token.clientId),
            ),
          );
        // Better Auth's code grant never reads `oauth_consent`: drop the pending codes too. The
        // value is Better Auth's JSON (`type` first); the CASE keeps other rows from being parsed.
        const codeClient = sql`(${auth_verification.value}::jsonb -> 'query' ->> 'client_id')`;
        await tx.delete(auth_verification).where(
          sql`case when ${auth_verification.value} like '{"type":"authorization_code",%' then (${auth_verification.value}::jsonb ->> 'userId') = ${userId} and ${
            clients
              ? sql`${codeClient} in (${sql.join(
                  clients.map((c) => sql`${c}`),
                  sql`, `,
                )})`
              : sql`true`
          } else false end`,
        );
        await tx
          .update(oauth_access_token)
          .set({ revoked: now })
          .where(
            and(
              eq(oauth_access_token.userId, userId),
              isNull(oauth_access_token.revoked),
              forClients(oauth_access_token.clientId),
            ),
          );
        return true;
      });
    },
  });
}

/**
 * A live token older than its (user, client) consent is an orphan: it outlived a revoke (an
 * in-flight code exchange or refresh rotation) and a reconnect must not revive it. Called after
 * every `/oauth2/consent`, so the reconnect's new consent revokes such tokens before its own code
 * is issued. Tokens minted under a consent are never older than it (both are stored in whole
 * seconds, so the comparison is strict). Only this user's rows. Logs nothing.
 */
export async function revokeOrphanTokens(db: Db, userId: string, now: Date): Promise<void> {
  for (const table of [oauth_refresh_token, oauth_access_token]) {
    await db
      .update(table)
      .set({ revoked: now })
      .where(
        and(
          eq(table.userId, userId),
          isNull(table.revoked),
          sql`exists (select 1 from ${oauth_consent} where ${oauth_consent.userId} = ${userId} and ${oauth_consent.clientId} = ${table.clientId} and ${lt(table.createdAt, oauth_consent.createdAt)})`,
        ),
      );
  }
}
