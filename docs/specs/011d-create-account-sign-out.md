---
id: 011d
slug: create-account-sign-out
milestone: M1
critical: true         # account creation UI, sign-out on a shared device, account-enumeration surface, per-person data in the client cache
deps: [011b]
blocked_on: ""
---

# 011d — Criar conta, Eu → Conta and sign-out

Owner-approved (issue #27, ADR-031). The design was settled in `docs/specs/011b-sign-in-screens.md` ("Decided for 011d"); this spec extracts it and reopens nothing. Order: 011a → 011c → 011b → **011d**.

Owner decisions carried over from ADR-031:
- Sign-out is one tap with no confirmation.
- Entrar's forgotten-password copy stays "Esqueceste-te da palavra-passe? Fala com quem gere o Prato." (011b's `auth.signIn.forgot`; there is no reset flow).
- Eu → Conta shows the person's own name and email.
- A member's email is never shown to the other member (their display name may be, in 012).

## Goal
Both members must be able to create their account on their phone (first come within the allowlist, 011) and to end their session, so that the second person on a shared phone never sees the first person's data. This item adds the pt-PT Criar conta screen (password-manager friendly, with one uniform message that never reveals whether an email is taken or allowlisted), an account section in Eu, and a sign-out that clears the client data cache. It uses only spec'd contracts: 011's `POST sign-up/email` and `POST sign-out` with `{ code }` errors, 011a's `GET /api/me`, and 011b's `AuthApi`, `meQuery`, `afterAuth`, `AuthLayout` and form primitives.

## Acceptance criteria
- [ ] AC1 — Criar conta form. Given `/criar-conta` (public sibling of `_app`, `AuthLayout`, `h1` and title "Criar conta · Prato" via `Screen`), Then it renders `<form method="post" noValidate>` with visible labels:
  - Nome: `name="name" autocomplete="name"`.
  - Email: the same attributes as Entrar (`type="email" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"`).
  - Palavra-passe: 011b's `PasswordField` with `autocomplete="new-password"` and `passwordrules="minlength: 12; maxlength: 128;"` (built from the limits constants, typed through a JSX augmentation), no `maxLength`, and the visible hint `auth.fields.passwordHint` linked by `aria-describedby`. The show/hide toggle behaves as in 011b AC5.
- [ ] AC2 — Limits parity. `src/auth/limits.ts` exports `MIN_PASSWORD_LENGTH = 12`, `MAX_PASSWORD_LENGTH = 128` and `MAX_NAME_LENGTH = 60`. A test fails when any differs from the same-named constant in `server/auth/http.ts`. The name is measured like the server does: trimmed, in code points.
- [ ] AC3 — Submit. Client checks: name 1–60 after trim, email `local@domain.tld`-shaped, password 12–128. Given invalid fields, Then each gets `aria-invalid` and `aria-describedby` error text, focus moves to the first one and no request is sent. Otherwise:
  - One `signUp` request is sent with the trimmed name; further submits are ignored while pending (button `aria-disabled`, label `auth.signUp.pending`).
  - Offline (`onlineManager`) sends nothing and shows `auth.errors.offline`.
  - On success: `queryClient.clear()`, then `afterAuth(location.searchStr)`; `kind: 'app'` navigates with replace (no or unsafe `next` → `/hoje`). The guard then reads `/api/me` from the server; the sign-up response body is never trusted or cached.
- [ ] AC4 — Errors (pure, `src/auth/errors.ts`). `signUpErrorKey(e)` takes the same input as 011b's `signInErrorKey`, is total and returns only catalog keys:
  - 400 `SIGN_UP_UNAVAILABLE` → `auth.errors.signUpUnavailable`, identical for a taken email and a non-allowlisted email.
  - `INVALID_EMAIL`, `INVALID_NAME`, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG` → the matching field error.
  - 429 → `auth.errors.signUpRateLimited`. 403 → `auth.errors.forbidden`. 503 → `auth.errors.unavailable`. `'network'` → `auth.errors.offline`. Anything else → `auth.errors.generic`.
  - Form errors render in the persistent `role="alert"` region above the submit button. Server `message` text is never rendered or logged.
- [ ] AC5 — Links and signed-in redirect.
  - Entrar gains a "Criar conta" link and Criar conta an "Entrar" link. Each carries the current search string unchanged (so `next` and 013a's OAuth query survive), and Criar conta's `validateSearch` keeps every param.
  - Given a session, When `/criar-conta` loads, Then `beforeLoad` redirects (replace) to `afterAuth(search).href`, as 011b AC4 does for Entrar. If `/api/me` fails, the form renders.
  - Entrar still shows `auth.signIn.forgot` with the ADR-031 copy, unchanged.
- [ ] AC6 — Eu → Conta. Given a session, When `/eu` renders, Then a "Conta" section (`h2`) shows "Sessão iniciada como {name}" and the caller's own email, both from the `_app` context `me` (011b AC3), plus a neutral secondary "Terminar sessão" button (≥ 44×44, no destructive styling). It replaces Eu's placeholder empty state. A 254-char email wraps with no horizontal scroll at 360px.
- [ ] AC7 — Sign-out. When the user taps "Terminar sessão", Then with no confirmation step:
  - One `POST /api/auth/sign-out` is sent; the button is `aria-disabled` with `screens.me.account.signingOut` and further taps are ignored.
  - On success: `queryClient.clear()`, then navigate (replace) to exactly `/entrar` with no `next`. `GET /api/me` is now 401. Pressing Back never shows a tab: it lands on Entrar.
  - On any failure (network, offline, 403, 429, 5xx): the user stays on `/eu`, still signed in, the cache is untouched, and `screens.me.account.signOutFailed` shows in a `role="alert"` region. The app never fakes a local sign-out (the HttpOnly cookie cannot be cleared client-side). A second tap retries.
  - No service-worker cache needs clearing (002b never caches `/api`).
- [ ] Privacy:
  - Conta renders only the caller's own `{ name, email }`. This item fetches and renders nothing about another member, so the other member's email appears nowhere (ADR-031).
  - After C signs out and A signs in on the same page, with no reload in between, the page text of all four tabs, `localStorage`, `sessionStorage`, IndexedDB and Cache Storage contain no "Pessoa C" and no `c@example.com`. The Query cache is proven empty after sign-out in a component test with a real `QueryClient`.
  - Taken and non-allowlisted sign-ups give byte-identical alert text, the same URL and no session cookie.
  - No request URL, storage value or console line ever contains a name, email or password. Nothing auth-related is written to web storage.
  - E2E users are synthetic (011c).
- [ ] pt-PT copy / a11y: informal "tu", neutral, never blaming (safety rule 6). New catalog keys and defaults:
  - `auth.signUp.{title,submit,pending,haveAccount}`: "Criar conta", "Criar conta", "A criar conta…", "Já tens conta?" (followed by a link named `auth.signIn.title`).
  - `auth.signIn.noAccount`: "Ainda não tens conta?" (followed by a link named `auth.signUp.title`).
  - `auth.fields.name`: "Nome". `auth.fields.passwordHint`: "Pelo menos {min} caracteres.".
  - `auth.fields.errors.{nameRequired,nameTooLong,passwordTooShort,passwordTooLong}`: "Escreve o teu nome.", "O nome pode ter até {max} caracteres.", "A palavra-passe precisa de pelo menos {min} caracteres.", "A palavra-passe pode ter até {max} caracteres.".
  - `auth.errors.signUpUnavailable`: "Não foi possível criar conta com estes dados. Se já tens conta, entra.". `auth.errors.signUpRateLimited`: "Demasiadas tentativas. Espera um pouco e tenta outra vez.".
  - `screens.me.account.{title,signedInAs,signOut,signingOut,signOutFailed}`: "Conta", "Sessão iniciada como {name}", "Terminar sessão", "A terminar sessão…", "Não foi possível terminar a sessão. Tenta outra vez.".
  - `screens.me.emptyTitle` and `emptyBody` are removed.
  - Inputs, buttons and links are ≥ 44px tall; it works at 360px; the tab order is skip link → Nome → Email → Palavra-passe → show/hide → Criar conta → Entrar link; Enter submits; herb focus ring; axe is clean in both themes for Criar conta (idle, error, pending) and Eu.
- [ ] Token budget (if MCP): N/A.

## Design
- **Domain (pure)**: none. `signUpErrorKey` and the limits are pure app helpers in `src/auth/`, next to 011b's.
- **API / MCP**: no server change. `AuthApi` (011b, `src/auth/api.ts`) gains `signUp(name, email, password): Promise<{ ok: true } | { ok: false; error }>` and `signOut(): Promise<{ ok: true } | { ok: false; error }>`, backed by the Better Auth client's `signUp.email` and `signOut`. Tests pass a fake.
- **DB**: none.
- **UI**:
  - `src/screens/CriarConta.tsx`: the form, reusing `TextField`, `PasswordField` and `Button` from `src/components/form.tsx` (add `hint` and attribute pass-through there only if missing).
  - `src/auth/passwordrules.d.ts`: `passwordrules?: string` on React's `InputHTMLAttributes`.
  - `src/screens/Eu.tsx`: the Conta section and sign-out. `src/screens/Entrar.tsx`: the link.
  - `src/router.tsx`: the `/criar-conta` route (`validateSearch`, `beforeLoad`).
  - States: pending (both buttons), field and form errors, offline, sign-out failure. Loading and guard errors are 011b's.
- **Files** (~420 changed lines): the above, plus `src/auth/{api,errors,limits}.ts`, `src/i18n/pt-PT.ts`, `tsconfig.server.json` (include `src/auth/limits.ts`). Tests: `src/auth/criar-conta.test.tsx`, `src/auth/errors.test.ts`, `src/screens/eu.test.tsx`, `src/auth/entrar.test.tsx` (link), `server/auth/limits-parity.test.ts`, `src/pwa/options.test.ts` (`/criar-conta` is an SPA fallback path). E2E: `e2e/fixtures.ts` (`ROUTES` row `/criar-conta`, `auth: false`, `nav: false`), `e2e/conta.spec.ts`. Docs: `screens.md` (Criar conta, Eu → Conta), `RUNBOOK.md` (the sign-up screen is 011d), `backlog.md`, `progress.md`.
- No new dependency.

## Test plan
- **Property tests** (fast-check, seeded):
  - `signUpErrorKey` always returns a catalog key, and never anything derived from `code` text outside the AC4 table.
  - Any error with code `SIGN_UP_UNAVAILABLE` maps to the same key, whatever its other fields.
  - The client's name and password checks agree with 011's `validateCredentials(body, true)` for a fixed valid email: random names (whitespace, astral code points) and passwords of length 0–200 are accepted by both or rejected by both (node project, next to the parity test; the pure checks live in `src/auth/limits.ts`).
- **Component tests** (jsdom, fake `AuthApi`, fresh router and real `QueryClient`):
  - AC1: attributes, including `passwordrules` and the hint's `aria-describedby`.
  - AC3: field errors and focus; one request on double submit; trimmed name; a seeded query is gone after success; unknown search params preserved.
  - AC4: each code; a fake `message: 'segredo-xyz'` is absent from the DOM.
  - AC5: both links keep `?next=%2Fcompras&x=1`; the signed-in redirect; the form renders when `getMe` throws.
  - AC6: name and email come from `me`; a fake `me` with extra fields renders none of them.
  - AC7: success order (`signOut` → cache empty → `/entrar` with an empty search); failure keeps the route and the seeded query and shows the alert; a double tap sends one request.
  - axe for Criar conta (idle, error, pending) and Eu (idle, sign-out failed).
- **Contract tests**: `limits-parity.test.ts` (AC2).
- **E2E** (011c harness; skipped with `E2E_BASE_URL`, so no account is ever created on a real deployment):
  - Serial journey, `mobile-360` only, `retries: 0`, starting signed out (C can register once per server run): C signs up and lands on `/hoje`; Eu shows "Pessoa C" and `c@example.com`; sign out lands on `/entrar`; Back stays on Entrar; sign in as A through the form; Eu shows A; the Privacy storage and page-text checks pass.
  - Sign-up with A's email and with `d@example.com` show identical alert text, the URL is unchanged and no cookie is set (three projects).
  - Sign-out failure: with `page.route` aborting `sign-out`, the alert shows, the URL stays `/eu`, and a reload is still signed in (uses its own fresh sign-in).
  - Autocomplete and `passwordrules` attributes, and the toggle, on WebKit.
- **003 updates**: the `/criar-conta` row runs AC3, AC4 and the 360px check signed out, locally and on previews.

## Out of scope
The harness (011c); Entrar, the guard, `safeNext` and `afterAuth` internals (011b); OAuth continuation logic (013a); household creation and the no-household redirect (012c); showing other members (012c: display name only, never email); password reset, change password or email, avatar, account deletion and export (066); removing a member (Later).

## Risks / notes
- **Clear versus guard race**: `queryClient.clear()` can make `AppLayout`'s `me` observer refetch, see `null` and redirect to `/entrar?next=%2Feu` (011b AC3). The final URL must be exactly `/entrar`: a `next` left behind would drop the next person on the previous person's last screen. The AC7 component and e2e tests assert the empty search.
- **Shared e2e sessions**: sign-out revokes the session server-side. Any test that signs out must use its own fresh sign-in, never 011c's `e2e/.auth/a.json`, or parallel tests lose their session.
- **Sign-up rate limit** is 3 per hour per IP (011). E2E stays under it through 011c's per-test `x-forwarded-for`; keep at most two sign-up attempts in one test.
- **First come within the allowlist**: there is no email verification (ADR-040). The RUNBOOK tells both members to create their accounts as soon as this screen is on the develop preview.
- **`passwordrules`** is a Safari-only hint. Chromium ignores it, and the server limits remain the authority.
- **iOS save-password prompt** needs a real `<form>` submit followed by a history change. Verify on an iPhone on the develop preview (PR note), together with 011b's check.
- **Better Auth client drift** (method names, error shape): the ACs specify behaviour; adapt `src/auth/api.ts` only.
