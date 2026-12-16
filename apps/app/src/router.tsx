import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import type { RouteComponent } from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';
import type { AuthApi, Me } from '@/auth/api';
import { HOME, afterAuth, entrarRedirect } from '@/auth/continuation';
import { meQuery } from '@/auth/session';
import { LoadingState, RouteError } from '@/components/states';
import { createClaudeApi } from '@/claude/api';
import type { ClaudeApi } from '@/claude/api';
import { createContextApi } from '@/context/api';
import type { ContextApi } from '@/context/api';
import { createRecipesApi } from '@/recipes/api';
import { createRecipeBankApi } from '@/recipes/bank-api';
import type { RecipeBankApi } from '@/recipes/bank-api';
import type { RecipesApi } from '@/recipes/api';
import { createWeekApi } from '@/week/api';
import type { WeekApi } from '@/week/api';
import { createPlanApi } from '@/plan/api';
import type { PlanApi } from '@/plan/api';
import { createHouseholdApi } from '@/household/api';
import { createPortionApi } from '@/me/portion';
import type { PortionApi } from '@/me/portion';
import { createLeftoversApi } from '@/me/leftovers';
import { createBodyApi } from '@/body/api';
import type { BodyApi } from '@/body/api';
import { createLazyPrefsApi } from '@/prefs/lazy-api';
import type { PrefsApi } from '@/prefs/api';
import { createSupplementsApi } from '@/supplements/api';
import type { SupplementsApi } from '@/supplements/api';
import type { LeftoversApi } from '@/me/leftovers';
import type { HouseholdApi } from '@/household/api';
import { captureInviteToken, pendingInvite, sessionTokenStorage } from '@/household/invite-token';
import { parseSearch, stringifySearch } from '@/lib/search';
import { Entrar } from '@/screens/Entrar';
import { Compras } from '@/screens/Compras';
import { createProductsApi } from '@/shopping/api';
import type { ProductsApi } from '@/shopping/api';
import { createReceiptApi, type ReceiptApi } from '@/receipts/receipt-api';
import { createEstimateApi } from '@/shopping/estimate-api';
import type { EstimateApi } from '@/shopping/estimate-api';
import { createStoresApi } from '@/shopping/stores-api';
import type { StoresApi } from '@/shopping/stores-api';
import { createShoppingApi } from '@/shopping/list-api';
import type { ShoppingApi } from '@/shopping/list-api';
import { OfflineStore, idbKeyValueStore } from '@/shopping/offline-store';
import type { KeyValueStore } from '@/shopping/offline-store';
import { Eu } from '@/screens/Eu';
import { Hoje } from '@/screens/Hoje';
import { NotFound } from '@/screens/NotFound';
import { Semana } from '@/screens/Semana';
import { AppError, AppLayout, AppPending } from '@/shell/AppLayout';
import { AuthLayout } from '@/shell/AuthLayout';
import { OnboardingLayout } from '@/shell/OnboardingLayout';
import { RootLayout } from '@/shell/RootLayout';

// Route splitting (066h): only the four tabs and Entrar are in the entry chunk; every other screen
// is its own chunk, loaded on navigation or intent preload.
const ConviteLazy = lazyRouteComponent(() => import('@/screens/Convite'), 'Convite');
const CriarCasaLazy = lazyRouteComponent(() => import('@/screens/CriarCasa'), 'CriarCasa');
const AutorizarLazy = lazyRouteComponent(() => import('@/screens/Autorizar'), 'Autorizar');
const LigarClaudeLazy = lazyRouteComponent(() => import('@/screens/LigarClaude'), 'LigarClaude');
const CasaLazy = lazyRouteComponent(() => import('@/screens/Casa'), 'Casa');
const CriarContaLazy = lazyRouteComponent(() => import('@/screens/CriarConta'), 'CriarConta');
const EstimativasLazy = lazyRouteComponent(() => import('@/screens/Estimativas'), 'Estimativas');
const MedicoesLazy = lazyRouteComponent(() => import('@/screens/Medicoes'), 'Medicoes');
const ReceitaEditarLazy = lazyRouteComponent(
  () => import('@/screens/ReceitaEditar'),
  'ReceitaEditar',
);
const ReceitaNovaLazy = lazyRouteComponent(() => import('@/screens/ReceitaNova'), 'ReceitaNova');
const RotinaLazy = lazyRouteComponent(() => import('@/screens/Rotina'), 'Rotina');
const PreferenciasLazy = lazyRouteComponent(() => import('@/screens/Preferencias'), 'Preferencias');
const PlanoLazy = lazyRouteComponent(() => import('@/screens/Plano'), 'Plano');
const PlanoEditarGeralLazy = lazyRouteComponent(
  () => import('@/screens/PlanoEditarGeral'),
  'PlanoEditarGeral',
);
const PlanoEditarGrupoLazy = lazyRouteComponent(
  () => import('@/screens/PlanoEditarGrupo'),
  'PlanoEditarGrupo',
);
const PlanoEditarMetasLazy = lazyRouteComponent(
  () => import('@/screens/PlanoEditarMetas'),
  'PlanoEditarMetas',
);
const PlanoEditarRegraLazy = lazyRouteComponent(
  () => import('@/screens/PlanoEditarRegra'),
  'PlanoEditarRegra',
);
const ReceitaLazy = lazyRouteComponent(() => import('@/screens/Receita'), 'Receita');
const ReceitasLazy = lazyRouteComponent(() => import('@/screens/Receitas'), 'Receitas');
const ReceitaIdeiaLazy = lazyRouteComponent(() => import('@/screens/ReceitaIdeia'), 'ReceitaIdeia');
const ReceitasIdeiasLazy = lazyRouteComponent(
  () => import('@/screens/ReceitasIdeias'),
  'ReceitasIdeias',
);
const SuplementosLazy = lazyRouteComponent(() => import('@/screens/Suplementos'), 'Suplementos');
const RecorrentesLazy = lazyRouteComponent(() => import('@/screens/Recorrentes'), 'Recorrentes');
const LojasLazy = lazyRouteComponent(() => import('@/screens/Lojas'), 'Lojas');

const LojaPrecosLazy = lazyRouteComponent(() => import('@/screens/LojaPrecos'), 'LojaPrecos');
const TalaoLazy = lazyRouteComponent(() => import('@/screens/Talao'), 'Talao');

export interface RouterContext {
  queryClient: QueryClient;
  auth: AuthApi;
  household: HouseholdApi;
  portion: PortionApi;
  leftovers: LeftoversApi;
  claude: ClaudeApi;
  recipes: RecipesApi;
  recipeBank: RecipeBankApi;
  products: ProductsApi;
  stores: StoresApi;
  receipts: ReceiptApi;
  estimate: EstimateApi;
  shopping: ShoppingApi;
  /** Queue and snapshot of the shared list kept for offline use (042f). */
  offline: OfflineStore;
  week: WeekApi;
  context: ContextApi;
  /** The caller's own food preferences (028): `self`, app-only. */
  prefs: PrefsApi;
  plan: PlanApi;
  supplements: SupplementsApi;
  body: BodyApi;
}

export const CRIAR_CASA = '/casa/nova';
export const CONVITE = '/convite';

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

// Session check (spec 011b, AC3), shared by `_app` and `_onboarding`. UX only: 011a's
// `requireSession` and 012's scoping are the authority. A failed check (network, 5xx, malformed)
// throws into `errorComponent`, never redirects. A cached session is used at once and revalidated
// in the background (a transient failure on a tab change must not take the app down offline);
// `useSessionWatch` acts on the result. Only a cold or signed-out cache waits for the server,
// without retries so offline fails promptly. `next` is the target for a signed-out visitor.
async function requireMe(context: RouterContext, next: string): Promise<Me> {
  const { queryClient, auth } = context;
  const options = meQuery(auth);
  const cached = queryClient.getQueryData(options.queryKey);
  if (cached) {
    queryClient.query(options).catch(() => undefined);
    return cached;
  }
  const me = await queryClient.query({ ...options, retry: false });
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirect contract
  if (!me) throw redirect(entrarRedirect(next));
  return me;
}

// The tabs need a household (spec 012c, AC2): without one, a pending invite goes to Aceitar
// convite, anything else to Criar casa.
const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_app',
  beforeLoad: async ({ context, location }) => {
    const me = await requireMe(context, location.href);
    if (!me.household) {
      const to = pendingInvite(sessionTokenStorage()) ? CONVITE : CRIAR_CASA;
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirect contract
      throw redirect({ to, replace: true });
    }
    return { me: { ...me, household: me.household } };
  },
  component: AppLayout,
  pendingComponent: AppPending,
  errorComponent: AppError,
});

// Criar casa and Aceitar convite (spec 012c, AC2): a session but no household required, no bottom
// nav. The invite fragment is captured here, not in `/convite`'s own `beforeLoad`, because a
// parent's `beforeLoad` runs first and its session check must never see (or forward) the token:
// capture → strip with a `replace` redirect → session check (`next` without a hash) → render.
const onboardingLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_onboarding',
  beforeLoad: async ({ context, location }) => {
    // Case and trailing slashes do not change the route, so they must not skip the capture.
    const path = location.pathname.toLowerCase().replace(/\/+$/, '');
    if (path === CONVITE && location.hash !== '') {
      captureInviteToken(location.hash, sessionTokenStorage());
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirect contract
      throw redirect({ href: CONVITE, replace: true });
    }
    return { me: await requireMe(context, location.pathname + location.searchStr) };
  },
  component: OnboardingLayout,
  pendingComponent: AppPending,
  errorComponent: AppError,
});

const criarCasaRoute = createRoute({
  getParentRoute: () => onboardingLayoutRoute,
  path: CRIAR_CASA,
  beforeLoad: ({ context }) => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router redirect contract
    if (context.me.household) throw redirect({ to: HOME, replace: true });
  },
  component: CriarCasaLazy,
});

const conviteRoute = createRoute({
  getParentRoute: () => onboardingLayoutRoute,
  path: CONVITE,
  component: ConviteLazy,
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
  component: CriarContaLazy,
});

/**
 * OAuth consent (spec 013a): public route (the screen asks the server, which requires a session),
 * no bottom nav. Every search param is the signed OAuth query and is kept unchanged.
 */
const autorizarRoute = createRoute({
  getParentRoute: () => authLayoutRoute,
  path: '/autorizar',
  validateSearch: (search: Record<string, unknown>): Record<string, unknown> => search,
  component: AutorizarLazy,
});

const tab = <P extends string>(path: P, component: RouteComponent) =>
  createRoute({ getParentRoute: () => appLayoutRoute, path, component });

const talaoRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/compras/talao',
  validateSearch: (search: Record<string, unknown>): { loja?: string } =>
    typeof search.loja === 'string' ? { loja: search.loja } : {},
  component: TalaoLazy,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  authLayoutRoute.addChildren([entrarRoute, criarContaRoute, autorizarRoute]),
  onboardingLayoutRoute.addChildren([criarCasaRoute, conviteRoute]),
  appLayoutRoute.addChildren([
    tab('/hoje', Hoje),
    tab('/semana', Semana),
    tab('/compras', Compras),
    // Itens recorrentes (041e): under the Compras tab, which stays current.
    tab('/compras/recorrentes', RecorrentesLazy),
    // Lojas (060d): the household's stores; the Compras tab stays current.
    tab('/compras/lojas', LojasLazy),
    // Preços de uma loja (060e).
    tab('/compras/lojas/$id', LojaPrecosLazy),
    // Importar talão (062e): lazy; `?loja=<id>` preselects the store.
    talaoRoute,
    tab('/eu', Eu),
    // Eu → Casa (012e): under the Eu tab, which stays current (`aria-current="page"`).
    tab('/eu/casa', CasaLazy),
    tab('/eu/claude', LigarClaudeLazy),
    // Rotina da casa (029c): the shared household context; the Eu tab stays current.
    tab('/eu/rotina', RotinaLazy),
    // Preferências alimentares (028): the person's own food preferences; the Eu tab stays current.
    tab('/eu/preferencias', PreferenciasLazy),
    // Plano alimentar (023c): the person's own plan, read-only review; the Eu tab stays current.
    tab('/eu/plano', PlanoLazy),
    // Editor do plano (023e): one part per screen, under the Eu tab.
    // Suplementos (025g): the person's own list; the Eu tab stays current.
    tab('/eu/suplementos', SuplementosLazy),
    // Medições and Perfil para estimativas (025b2): the person's own body data.
    tab('/eu/medicoes', MedicoesLazy),
    tab('/eu/estimativas', EstimativasLazy),
    tab('/eu/plano/editar/metas', PlanoEditarMetasLazy),
    tab('/eu/plano/editar/geral', PlanoEditarGeralLazy),
    tab('/eu/plano/editar/grupo/$index', PlanoEditarGrupoLazy),
    tab('/eu/plano/editar/regra/$index', PlanoEditarRegraLazy),
    // Receitas da casa (026b): reached from Semana and Eu, so no tab is current.
    tab('/receitas', ReceitasLazy),
    tab('/receitas/nova', ReceitaNovaLazy),
    // Ideias de receitas (027c): the read-only recipe bank, add-to-household.
    tab('/receitas/ideias', ReceitasIdeiasLazy),
    tab('/receitas/ideias/$bankId', ReceitaIdeiaLazy),
    tab('/receitas/$id', ReceitaLazy),
    tab('/receitas/$id/editar', ReceitaEditarLazy),
  ]),
]);

export const routerDefaults = {
  defaultPendingComponent: LoadingState,
  defaultErrorComponent: RouteError,
  defaultPendingMs: 300,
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
  household = createHouseholdApi(),
  portion = createPortionApi(),
  leftovers = createLeftoversApi(),
  claude = createClaudeApi(),
  recipes = createRecipesApi(),
  recipeBank = createRecipeBankApi(),
  products = createProductsApi(),
  stores = createStoresApi(),
  receipts = createReceiptApi(),
  estimate = createEstimateApi(),
  shopping = createShoppingApi(),
  offlineStorage,
  week = createWeekApi(),
  context = createContextApi(),
  prefs = createLazyPrefsApi(),
  plan = createPlanApi(),
  supplements = createSupplementsApi(),
  body = createBodyApi(),
}: {
  history?: RouterHistory;
  queryClient: QueryClient;
  auth: AuthApi;
  household?: HouseholdApi;
  portion?: PortionApi;
  leftovers?: LeftoversApi;
  claude?: ClaudeApi;
  recipes?: RecipesApi;
  recipeBank?: RecipeBankApi;
  products?: ProductsApi;
  stores?: StoresApi;
  receipts?: ReceiptApi;
  estimate?: EstimateApi;
  shopping?: ShoppingApi;
  offlineStorage?: KeyValueStore;
  week?: WeekApi;
  context?: ContextApi;
  prefs?: PrefsApi;
  plan?: PlanApi;
  supplements?: SupplementsApi;
  body?: BodyApi;
}) {
  return createRouter({
    routeTree,
    ...(history ? { history } : {}),
    context: {
      queryClient,
      auth,
      household,
      portion,
      leftovers,
      claude,
      recipes,
      recipeBank,
      products,
      stores,
      receipts,
      estimate,
      shopping,
      offline: new OfflineStore(offlineStorage ?? idbKeyValueStore()),
      week,
      context,
      prefs,
      plan,
      supplements,
      body,
    },
    ...routerDefaults,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
