/**
 * Better Auth browser client (011's package; no new dependency). Its nanostore `useSession` is
 * never used: TanStack Query's `me` entry is the only session cache, and nothing subscribes to the
 * session atom, so it never fetches `get-session`.
 *
 * 013a: `oauthProviderClient()` adds the page's signed OAuth query (`oauth_query`) to every POST
 * when one is present (sign-in, sign-up, consent). The default redirect fetch plugin is off: the
 * adapter returns the server's continuation URL and the screens navigate to it themselves, so
 * there is exactly one, testable, navigation point.
 */
import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { createAuthClient } from 'better-auth/client';

export const authClient = createAuthClient({
  basePath: '/api/auth',
  plugins: [oauthProviderClient()],
  disableDefaultFetchPlugins: true,
});
