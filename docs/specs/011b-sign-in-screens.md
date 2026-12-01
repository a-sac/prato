---
id: 011b
slug: sign-in-screens
milestone: M1
critical: true         # sign-in UI, session-gated routing, open-redirect surface, per-person data on a shared device
deps: [011, 011a, 002a, 011c]
blocked_on: ""
---

# 011b — Entrar, auth client, `_app` guard with a safe `next`

The full item (harness, Entrar, Criar conta, guard, sign-out, e2e) is about 1,250 changed lines, so it is split into three. **011c** is the DB-backed e2e/dev auth harness (lands first). **011b** (this spec) is the auth client, the `me` query, the `_app` guard, safe `next`, the 013a continuation hook and the Entrar screen. **011d** is Criar conta, the Eu account section with sign-out, and the two-user journey. 011c and 011d are decided below so their specs stay thin. The caller records the split in `docs/backlog.md` (011b deps gain 011a and 011c; 011d deps 011b).

## Goal
Both members need to sign in on their phones, and every screen with person data must sit behind a session. This item delivers the pt-PT Entrar screen (iOS password-manager friendly), a guard on 002a's pathless `_app` route that sends signed-out users to Entrar and back to where they were (same origin only), uniform error copy that never reveals whether an email has an account, and a clean hook for 013a's OAuth sign-in continuation. It uses only spec'd contracts: 011's `POST sign-in/email`, `{ code }` errors, 429 and 503 `auth_unconfigured`; 011a's `GET /api/me` (401 `unauthenticated`, which also applies the allowlist re-check) and 403 `forbidden_origin`.

## Acceptance criteria
- [ ] AC1 Safe `next` (pure, `src/auth/next.ts`). `safeNext(raw: unknown): string | null` returns `pathname + search + hash` of `new URL(raw, 'https://prato.invalid')` only if `raw` is a string of ≤ 1024 chars that starts with exactly one `/` (second char not `/` or `\`), contains no `\`, no control or whitespace chars (`\t`, `\n`, `\r`, U+0000–U+001F, U+007F), the parsed origin is unchanged, and the pathname is not `/entrar`, `/criar-conta`, or under `/api`, `/mcp`, `/.well-known`. Otherwise `null`. Callers fall back to `/hoje`. Navigation uses only `router.navigate({ href, replace: true })` / `redirect({ href })`, never `location.assign` or `window.open`.
- [ ] AC2 Continuation hook (`src/auth/continuation.ts`). `afterAuth(searchStr): { kind: 'app'; href: string } | { kind: 'server' }`. In 011b it always returns `{ kind: 'app', href: safeNext(next) ?? '/hoje' }`. 013a adds the `server` branch (a signed OAuth query is present, so `oauthProviderClient()` performs the redirect and Entrar does not navigate). Both the post-sign-in step (AC6) and the signed-in redirect (AC4) go through it. The Entrar route's `validateSearch` keeps every other search param unchanged (it only reads `next`).
- [ ] AC3 Guard. `_app` gets `beforeLoad` that calls `queryClient.ensureQueryData(meQuery(auth))` (`GET /api/me`; 401 → `null`) with `revalidateIfStale`, and returns `{ me }` into the route context:
  - Implementation note (ADR-053): `ensureQueryData({ revalidateIfStale })` is deprecated in the installed TanStack Query, so the guard is cached-first: a cached non-null `me` is returned at once and revalidated in the background (`query()` with errors swallowed); with no cache or a cached `null` it awaits `queryClient.query(meQuery(auth))` with `retry: false`. `AppLayout`'s watch clears every other query and redirects when `me` turns `null`, and clears them and re-runs the guard when it turns into a different user.
  - `null` → `redirect({ to: '/entrar', search: { next: location.href }, replace: true })`. `next` is omitted when the target is exactly `/hoje`. So `/semana?x=1` gives `/entrar?next=%2Fsemana%3Fx%3D1`, and `/` gives `/entrar`.
  - A session → the tab renders. The query runs again on window focus, and `AppLayout` redirects the same way if it turns `null` (sign-out in another tab, expired or revoked session).
  - An error (network, 5xx, 503, malformed body) → no redirect and no tab content: `_app`'s `errorComponent` renders `ErrorState` inside `<main id="conteudo">` (retry = `router.invalidate()`), with the offline banner when offline. `_app`'s `pendingComponent` wraps `LoadingState` in the same `main`.
  - NotFound stays public (002a AC5).
- [ ] AC4 Signed in at Entrar. Given a session, When `/entrar` loads, Then `beforeLoad` redirects (replace) to `afterAuth(search).href` (`/entrar?next=%2Fcompras` → `/compras`; no or unsafe `next` → `/hoje`). If `/api/me` fails, the form renders (sign-in must stay possible).
- [ ] AC5 Entrar form (`/entrar`, `AuthLayout`: `<header>` with the app name, `<main id="conteudo">`, no bottom nav; `h1` and title "Entrar · Prato" via `Screen`):
  - `<form method="post" noValidate>` (credentials can never reach a URL) with visible `<label>`s.
  - Email: `type="email" name="email" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"`.
  - Password: `type="password" name="password" autocomplete="current-password"`, same capitalisation/correction attributes, no `maxLength` (no silent truncation of pasted passwords).
  - Show/hide: a `<button type="button">` ≥ 44×44 with constant name `auth.password.show`, `aria-pressed`, `aria-controls` = the input id, Eye/EyeOff icons `aria-hidden`. It toggles `type` without losing value or focus, and resets to `password` on submit and on unmount, so password managers see a password field when they offer to save.
  - Static line `auth.signIn.forgot` (no reset flow, ADR-019). No Criar conta link until 011d.
- [ ] AC6 Submit. Client checks: email non-empty and `local@domain.tld`-shaped, password non-empty. Invalid fields get `aria-invalid` + `aria-describedby` error text and focus moves to the first one; no request is sent. Otherwise one `signIn.email` request (further submits ignored while pending; button `aria-disabled` with `auth.signIn.pending`). Offline (`onlineManager`) sends nothing and shows `auth.errors.offline`. On success: `queryClient.clear()`, then `afterAuth(location.searchStr)`; `kind: 'app'` → navigate (replace), and the guard refetches `/api/me` from the server (the client never trusts the sign-in response body).
- [ ] AC7 Errors (pure, `src/auth/errors.ts`). `signInErrorKey(e: { status?: number; code?: unknown } | 'network')` is total and returns only catalog keys:
  - 401 `INVALID_EMAIL_OR_PASSWORD`, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG` → `auth.errors.invalidCredentials` (identical for unknown email, wrong password, removed-from-allowlist).
  - `INVALID_EMAIL` → the email field error. 429 → `auth.errors.rateLimited`. 403 → `auth.errors.forbidden`. 503 → `auth.errors.unavailable`. `'network'` → `auth.errors.offline`. Anything else → `auth.errors.generic`.
  - Form errors render in a persistent `role="alert"` region above the submit button. Server `message` text is never rendered or logged.
- [ ] Privacy:
  - `meQuery`'s `queryFn` keeps only `{ userId, name, email }` (012 adds `household`); every other field is dropped before caching. The client never calls `get-session` (its body carries the session token).
  - Nothing auth-related goes to `localStorage`, `sessionStorage` or IndexedDB; the session cookie stays HttpOnly (`document.cookie` lacks it).
  - Sign-in clears the whole Query cache first, so a second person on the same phone never sees cached data from the first.
  - No request URL ever contains the email or password; the console never does either.
  - The guard reads only the caller's own session; 011a/012 remain the server-side authority.
  - Fixtures and e2e users are synthetic (011c).
- [ ] pt-PT copy / a11y: new catalog keys `auth.signIn.{title,submit,pending,forgot}`, `auth.fields.{email,password}`, `auth.fields.errors.{emailRequired,emailInvalid,passwordRequired}`, `auth.password.show`, `auth.errors.{invalidCredentials,rateLimited,forbidden,unavailable,offline,generic}`. Informal "tu", neutral, never blaming (safety rule 6). Defaults: "Entrar", "A entrar…", "Email", "Palavra-passe", "Mostrar palavra-passe", "Esqueceste-te da palavra-passe? Fala com quem gere o Prato.", "Email ou palavra-passe incorretos.", "Demasiadas tentativas. Espera um minuto e tenta outra vez.", "Não foi possível confirmar o pedido. Recarrega a página e tenta outra vez.", "Não é possível entrar neste momento. Tenta mais tarde.", "Sem ligação à internet. Liga-te e tenta outra vez.", "Algo correu mal. Tenta outra vez.", "Escreve o teu email.", "Escreve um email válido.", "Escreve a tua palavra-passe.". Inputs and buttons are ≥ 44px tall; it works at 360px; the tab order is skip link → email → password → show/hide → Entrar; Enter submits; herb focus ring; axe is clean in both themes.
- [ ] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none. `safeNext`, `afterAuth` and `signInErrorKey` are pure app helpers in `src/auth/` (URL and UI policy, not product logic), with property tests.
- **Auth client** (`src/auth/client.ts`): `createAuthClient({ basePath: '/api/auth', plugins: [] })` from `better-auth/client` (011's package, no new dependency; 013a appends `oauthProviderClient()`). It does not use Better Auth's nanostore `useSession`: TanStack Query is the only session cache.
- **Adapter** (`src/auth/api.ts`): `AuthApi = { getMe(): Promise<Me | null>; signIn(email, password): Promise<{ ok: true } | { ok: false; error }> }`. `getMe` is a same-origin `fetch('/api/me')`; `parseMe(status, body)` returns `Me = { userId, name, email }`, `null` on 401, or throws on anything else or a malformed body. `RouterContext` becomes `{ queryClient, auth: AuthApi }`; `createAppRouter({ history?, queryClient, auth })`, `main.tsx` passes `createAuthApi(authClient)`, and tests pass a fake.
- **Me query** (`src/auth/session.ts`): `meKey = ['me']`, `meQuery(auth)` (`staleTime` 5 min, `retry` only on network errors, `refetchOnWindowFocus: true`). 012 extends `Me` and 012c adds the no-household redirect in the same `beforeLoad`.
- **API / MCP / DB**: none. CSP unchanged (`connect-src 'self'`). The SW denylist is unchanged: `/entrar` is an SPA path (add it to the `options.test.ts` fallback cases).
- **UI**: `src/components/form.tsx` holds hand-written `Button`, `TextField` and `PasswordField` primitives (shadcn shape and names, tokens `rounded-input`, `border-line`, `bg-surface`, `min-h-11`; no cva/radix). Also `src/shell/AuthLayout.tsx`, `src/screens/Entrar.tsx`, and the `router.tsx` guard, Entrar route and `_app` pending/error components.
- **Files** (about 610 lines): `src/auth/{client,api,session,session-watch,next,continuation,errors,fields}.ts` with `{next,errors,session}.test.ts`; `src/components/form.tsx`; `src/shell/{AuthLayout,AppLayout}.tsx`; `src/screens/Entrar.tsx`; `src/router.tsx`, `src/main.tsx`, `src/i18n/pt-PT.ts`; `src/auth/entrar.test.tsx`, `src/shell/shell.test.tsx` (guard, fake `AuthApi`), `src/pwa/options.test.ts`; `e2e/{fixtures,routes.spec,keyboard.spec}.ts`, `e2e/entrar.spec.ts`. Docs: `decisions.md` (Proposed ADR below), `backlog.md`, `progress.md`, `screens.md` (Entrar).

## Test plan
- **Property tests** (fast-check, seeded, ≥ 500 runs for `safeNext`):
  - For any string, the result is `null`, or a string starting with `/` but not `//`, whose `new URL(r, base).origin === base` for three different bases.
  - It is idempotent: `safeNext(r) === r`.
  - Every adversarial generator gives `null`: `//host`, `/\host`, `\/host`, scheme-relative with tabs or newlines inserted anywhere, `https:`, `javascript:` and `data:` in any case, encoded and mixed-case variants of `/entrar`, `/api`, `/mcp` and `/.well-known`.
  - Paths built from safe segments, query and fragment round-trip unchanged.
  - `signInErrorKey` always returns a catalog key and never returns anything derived from `code` text outside the table.
  - `afterAuth` always returns an `href` that `safeNext` accepts.
- **Component tests** (jsdom, fake `AuthApi`, fresh router + QueryClient):
  - AC3: null → redirect URL; error → ErrorState in `main`, no redirect; session → tab; null after a focus refetch → Entrar.
  - AC4.
  - AC5: attributes, toggle semantics, reset on submit.
  - AC6: field errors and focus, one request on double submit, cache cleared (a seeded query is gone), unknown search params preserved.
  - AC7: each code; a fake `message: 'segredo-xyz'` is absent from the DOM.
  - `parseMe` drops unknown fields (a fake body with `token` and `person` caches only the three fields).
  - axe for Entrar idle, error and pending.
- **E2E** (011c harness, `mobile-360`, `mobile-360-webkit`, `desktop`):
  - `entrar.spec.ts`: signed out `/semana?x=1` → Entrar → sign in as A → `/semana?x=1`.
  - `next` set to `https://evil.example/` and to `/\evil.example` both land on `/hoje`, with no request to `evil.example`.
  - An unknown email and A's email with a wrong password show identical alert text, the URL is unchanged, and no cookie is set.
  - The 6th wrong attempt from one IP shows the rate-limit copy.
  - Signed in at `/entrar?next=%2Fcompras` → `/compras`.
  - Autocomplete attributes; the toggle on WebKit.
  - After sign-in: no storage value and no request URL contains the email or password, `document.cookie` lacks the session cookie, and the console has no errors.
- **003 updates**:
  - `ROUTES` rows gain `{ auth, nav }` and add `/entrar`.
  - Locally, auth routes use A's `storageState`. With `E2E_BASE_URL` (preview), they assert the redirect to `/entrar?next=…` and the Entrar `h1` instead.
  - `/` ends at `/hoje` signed in and at `/entrar` signed out.
  - The AC6 nav checks run only where `nav`.
  - The keyboard spec uses the stored session and is skipped on previews.

## Out of scope
Criar conta, the Eu account section and sign-out (011d); the harness (011c); server-side `/api/me`, `requireSession`, the origin guard and the allowlist re-check (011a); the no-household redirect (012c); OAuth continuation logic (013a); password reset, remember-me, passkeys.

### Decided for 011c (e2e/dev auth harness, critical, ~230 lines, deps 011a)
- `server/synthetic.ts` exports `createSyntheticApi({ origin, migrationsFolder })`. It creates a fresh PGlite with migrations applied (`createTestDb` gains an optional `migrationsFolder`) and builds `createApp({ commit: 'e2e', db, auth })` with a literal `AuthConfig`: a synthetic ≥ 32-char secret, `baseURL` = `trustedOrigins` = `origin`, allowlist `a@example.com`, `b@example.com`, `c@example.com`. It seeds "Pessoa A" and "Pessoa B" via `auth.api.signUpEmail`; C stays free for 011d's sign-up journey. Passwords are low-entropy synthetic constants in `e2e/users.ts`.
- `serve-output.ts --api synthetic` refuses to start when `VERCEL` is set. It esbuild-bundles `server/synthetic.ts` to `apps/app/.e2e/api.mjs` (gitignored, `@electric-sql/pglite` external) and uses it instead of the function listener. Static files and routes still come from `.vercel/output`.
- Playwright `webServer` uses `--api synthetic` with `reuseExistingServer: false`, so every run gets a fresh DB.
- A `setup` project signs A and B in through the API (Origin header set) and writes `e2e/.auth/{a,b}.json` (gitignored). The projects depend on it, and it is skipped with `E2E_BASE_URL`.
- An auto fixture sets a per-test `x-forwarded-for` from a hash of `testInfo.testId` into `10.x.y.z`. It is local only: Vercel overwrites the header. It keeps 011's real rate limits on without cross-test interference.
- `server/dev.ts` uses the same synthetic API (origin `http://localhost:5173`), so `pnpm dev` works offline with A and B.
- `smoke-output.ts` fails the build if the production function bundle contains `pglite` or the synthetic secret marker.
- E2E: `/api/me` with A's state returns A only; `/api/health` gives `auth: "ok"`, `db: "ok"`.

### Decided for 011d (Criar conta + sign-out, critical, ~420 lines, deps 011b)
- `/criar-conta` uses the same layout. Fields:
  - Nome (`autocomplete="name"`, 1–60 after trim).
  - Email (`username`).
  - Palavra-passe (`new-password`, `passwordrules="minlength: 12; maxlength: 128;"` via a typed JSX augmentation; hint "Pelo menos 12 caracteres.").
  - Limits are constants with a parity test against 011's server constants.
- `SIGN_UP_UNAVAILABLE` → "Não foi possível criar conta com estes dados. Se já tens conta, entra.", identical for taken and non-allowlisted emails. `INVALID_*` / `PASSWORD_TOO_*` → field errors; 429 → "Demasiadas tentativas. Espera um pouco e tenta outra vez."
- Entrar ↔ Criar conta links carry the current search string unchanged. On success the app clears the cache and uses `afterAuth`.
- Eu gains a "Conta" section ("Sessão iniciada como {name}", own email) and a neutral secondary "Terminar sessão" button (≥ 44px, no confirmation).
- Sign-out: `POST sign-out` → `queryClient.clear()` → `/entrar` (replace, no `next`). On failure, it stays signed in and shows "Não foi possível terminar a sessão. Tenta outra vez." (the HttpOnly cookie can't be cleared client-side, so it never fakes a local sign-out). No SW cache needs clearing (002b).
- E2E serial journey (`mobile-360` only, `retries: 0`):
  1. C signs up and lands on `/hoje`; Eu shows "Pessoa C".
  2. Sign out.
  3. Sign in as A; Eu shows A, and the page text, storage and Query cache contain no "Pessoa C" or `c@example.com`.
- Taken versus non-allowlisted sign-up errors match exactly. The autocomplete and `passwordrules` attributes are present.

## Proposed ADR (caller adds to `docs/decisions.md`): "Sign-in UI, route guard and synthetic auth harness"
- pt-PT routes `/entrar` and `/criar-conta`, public siblings of `_app`. The `_app` guard uses one TanStack Query `me` entry (`GET /api/me`, so 011a's allowlist re-check applies) holding only `{ userId, name, email }`; the SPA never reads `get-session`. A failed session check shows an error, never a redirect. Sign-in and sign-out clear the Query cache.
- `next` is a same-origin relative path checked by `safeNext` (no auth or server paths) and followed only through the router. `afterAuth` is the single continuation point that 013a extends. Entrar preserves unknown search params.
- Uniform `{ code }` → catalog mapping; server messages are never shown. Password UX: a show/hide toggle (`aria-pressed`, reset on submit), `username` / `current-password` / `new-password` + `passwordrules`, no `maxLength`.
- Hand-written form primitives (shadcn names, no cva/radix) until a component needs Radix behaviour. `RouterContext` gains an `AuthApi` adapter for testability.
- E2E and dev use an in-process PGlite synthetic API that is never in `.vercel/output` (smoke-checked), with a per-test `x-forwarded-for` locally. No new dependencies.

## Risks / notes
- **Better Auth client drift** (the error object shape, method names): the ACs specify behaviour; adapt `api.ts` only.
- **iOS save-password prompt**: it relies on a real `<form>` submit followed by a history change. Verify manually on an iPhone on the develop preview (PR note).
- **The guard is UX, not security**: 011a's `requireSession` and 012's scoping are the authority; a removed-from-allowlist user is redirected on the next `/api/me` (011a AC2).
- **Offline cold start** shows the error state, not Entrar. That is acceptable until offline data (042).
