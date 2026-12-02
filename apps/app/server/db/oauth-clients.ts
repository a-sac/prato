/**
 * OAuth client bookkeeping (spec 013, 013a). Trusted zone: reads `oauth_client` to count recent DCR
 * clients for the registration cap (CIMD clients, whose `client_id` is their metadata URL, do not
 * count) and one client's display fields for the consent screen. Reads no user data, logs nothing.
 */
import { and, count, eq, gt, notLike, sql } from 'drizzle-orm';
import { oauth_client } from './schema.ts';
import type { Db } from './types.ts';

/** DCR clients created in the last `windowS` seconds (a rolling cap, so it never locks forever). */
export async function countDcrClients(db: Db, windowS: number): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(oauth_client)
    .where(
      and(
        notLike(oauth_client.clientId, 'https://%'),
        gt(oauth_client.createdAt, sql`now() - make_interval(secs => ${windowS})`),
      ),
    );
  return row?.n ?? 0;
}

/**
 * The fields 013a's consent screen needs from one client (`buildConsentInfo`), or null. Never the
 * secret, logo, client URI or any other metadata.
 */
export async function findConsentClient(
  db: Db,
  clientId: string,
): Promise<{
  clientId: string;
  name: string | null;
  redirectUris: string[];
  disabled: boolean;
} | null> {
  const [row] = await db
    .select({
      clientId: oauth_client.clientId,
      name: oauth_client.name,
      redirectUris: oauth_client.redirectUris,
      disabled: oauth_client.disabled,
    })
    .from(oauth_client)
    .where(eq(oauth_client.clientId, clientId))
    .limit(1);
  return row ? { ...row, disabled: row.disabled === true } : null;
}
