/**
 * OAuth client bookkeeping (spec 013). Trusted zone: reads `oauth_client` only to count recent DCR
 * clients for the registration cap. CIMD clients (whose `client_id` is their metadata URL) do
 * not count. Reads no user data and logs nothing.
 */
import { and, count, gt, notLike, sql } from 'drizzle-orm';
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
