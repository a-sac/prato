import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
} from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { LoadingState, RouteError } from '@/components/states';
import { Compras } from '@/screens/Compras';
import { Eu } from '@/screens/Eu';
import { Hoje } from '@/screens/Hoje';
import { NotFound } from '@/screens/NotFound';
import { Semana } from '@/screens/Semana';
import { AppLayout } from '@/shell/AppLayout';
import { RootLayout } from '@/shell/RootLayout';

export interface RouterContext {
  queryClient: QueryClient;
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
    throw redirect({ to: '/hoje', replace: true });
  },
});

const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_app',
  component: AppLayout,
});

const tab = <P extends string>(path: P, component: () => ReactElement) =>
  createRoute({ getParentRoute: () => appLayoutRoute, path, component });

const routeTree = rootRoute.addChildren([
  indexRoute,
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
} as const;

export function createAppRouter({
  history,
  queryClient,
}: {
  history?: RouterHistory;
  queryClient: QueryClient;
}) {
  return createRouter({
    routeTree,
    ...(history ? { history } : {}),
    context: { queryClient },
    ...routerDefaults,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
