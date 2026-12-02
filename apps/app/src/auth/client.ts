/**
 * Better Auth browser client (011's package; no new dependency). Its nanostore `useSession` is
 * never used: TanStack Query's `me` entry is the only session cache, and nothing subscribes to the
 * session atom, so it never fetches `get-session`.
 *
 * 013a: `oauthProviderClient()` is used for its typed endpoints only. Its fetch plugin, which adds
 * whatever signed-looking query the page URL has to every POST, is removed: a crafted
 * `?sig=…&ba_param=…` would then break sign-out (the server rejects a bad `oauth_query`). Entrar,
 * Criar conta and Autorizar pass `oauth_query` explicitly (`AuthApi`). The default redirect fetch
 * plugin is off too: the adapter returns the server's continuation URL and the screens navigate to
 * it themselves, so there is exactly one, testable, navigation point.
 */
import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { createAuthClient } from 'better-auth/client';

export const authClient = createAuthClient({
  basePath: '/api/auth',
  plugins: [{ ...oauthProviderClient(), fetchPlugins: [] }],
  disableDefaultFetchPlugins: true,
});
