import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
} from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { AuthApi } from '@/auth/api';
import { HOME, afterAuth, entrarRedirect } from '@/auth/continuation';
import { meQuery } from '@/auth/session';
import { LoadingState, RouteError } from '@/components/states';
import { parseSearch, stringifySearch } from '@/lib/search';
import { Autorizar } from '@/screens/Autorizar';
import { CriarConta } from '@/screens/CriarConta';
import { Entrar } from '@/screens/Entrar';
import { Compras } from '@/screens/Compras';
import { Eu } from '@/screens/Eu';
import { Hoje } from '@/screens/Hoje';
import { NotFound } from '@/screens/NotFound';
import { Semana } from '@/screens/Semana';
import { AppError, AppLayout, AppPending } from '@/shell/AppLayout';
import { AuthLayout } from '@/shell/AuthLayout';
import { RootLayout } from '@/shell/RootLayout';

export interface RouterContext {
  queryClient: QueryClient;
  auth: AuthApi;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  notFoundComponent: NotFound,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirect contract
    throw redirect({ to: HOME, replace: true });
  },
});

// Session guard (spec 011b, AC3). UX only: 011a's `requireSession` and 012's scoping are the
// authority. A failed check (network, 5xx, malformed) throws into `errorComponent`, never redirects.
// A cached session is used at once and revalidated in the background (a transient failure on a
// tab change must not take the app down offline); `AppLayout`'s watch acts on the result. Only a
// cold or signed-out cache waits for the server, without retries so offline fails promptly.
const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_app',
  beforeLoad: async ({ context, location }) => {
    const { queryClient, auth } = context;
    const options = meQuery(auth);
    const cached = queryClient.getQueryData(options.queryKey);
    if (cached) {
      queryClient.query(options).catch(() => undefined);
      return { me: cached };
    }
    const me = await queryClient.query({ ...options, retry: false });
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirect contract
    if (!me) throw redirect(entrarRedirect(location.href));
    return { me };
  },
  component: AppLayout,
  pendingComponent: AppPending,
  errorComponent: AppError,
});

// Public auth screens (Entrar, Criar conta): siblings of `_app`, no bottom nav.
const authLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_auth',
  component: AuthLayout,
});

/** Entrar reads only `next`; every other search param (013a's OAuth query) is kept unchanged. */
export type EntrarSearch = Record<string, unknown> & { next?: unknown };

// AC4 (011b) / AC5 (011d): already signed in → continue. If `/api/me` fails, the form renders.
async function continueIfSignedIn({
  context,
  location,
}: {
  context: RouterContext;
  location: { searchStr: string };
}) {
  let me;
  try {
    me = await context.queryClient.query({ ...meQuery(context.auth), retry: false });
  } catch {
    return;
  }
  if (!me) return;
  const next = afterAuth(location.searchStr);
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirect contract
  if (next.kind === 'app') throw redirect({ href: next.href, replace: true });
}

const entrarRoute = createRoute({
  getParentRoute: () => authLayoutRoute,
  path: '/entrar',
  validateSearch: (search: Record<string, unknown>): EntrarSearch => search,
  beforeLoad: continueIfSignedIn,
  component: Entrar,
});

/** Like Entrar: every search param (`next`, 013a's OAuth query) is kept unchanged. */
const criarContaRoute = createRoute({
  getParentRoute: () => authLayoutRoute,
  path: '/criar-conta',
  validateSearch: (search: Record<string, unknown>): EntrarSearch => search,
  beforeLoad: continueIfSignedIn,
  component: CriarConta,
});

/**
 * OAuth consent (spec 013a): public route (the screen asks the server, which requires a session),
 * no bottom nav. Every search param is the signed OAuth query and is kept unchanged.
 */
const autorizarRoute = createRoute({
  getParentRoute: () => authLayoutRoute,
  path: '/autorizar',
  validateSearch: (search: Record<string, unknown>): Record<string, unknown> => search,
  component: Autorizar,
});

const tab = <P extends string>(path: P, component: () => ReactElement) =>
  createRoute({ getParentRoute: () => appLayoutRoute, path, component });

const routeTree = rootRoute.addChildren([
  indexRoute,
  authLayoutRoute.addChildren([entrarRoute, criarContaRoute, autorizarRoute]),
  appLayoutRoute.addChildren([
    tab('/hoje', Hoje),
    tab('/semana', Semana),
    tab('/compras', Compras),
    tab('/eu', Eu),
  ]),
]);

export const routerDefaults = {
  defaultPendingComponent: LoadingState,
  defaultErrorComponent: RouteError,
  defaultPendingMs: 1000,
  defaultPendingMinMs: 300,
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  // 013a: keep the signed OAuth query byte-for-byte (see `@/lib/search`).
  parseSearch,
  stringifySearch,
} as const;

export function createAppRouter({
  history,
  queryClient,
  auth,
}: {
  history?: RouterHistory;
  queryClient: QueryClient;
  auth: AuthApi;
}) {
  return createRouter({
    routeTree,
    ...(history ? { history } : {}),
    context: { queryClient, auth },
    ...routerDefaults,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
