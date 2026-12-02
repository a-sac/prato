---
id: 013
slug: mcp-oauth
milestone: M1
critical: true         # OAuth 2.1 authorization server, MCP bearer auth, token audience binding, new auth tables; MCP privacy boundary
deps: [012]
blocked_on: ""
---

# 013 — MCP OAuth 2.1 authorization server: Better Auth `mcp()` + CIMD, DCR fallback, PKCE, discovery

The full item (authorization server, consent screen, `/mcp` endpoint, `context` tool, revocation) is about 1,700 changed lines, so it is split into four. **013** (this spec) is the authorization server: plugins, tables, discovery, client and redirect policy, Vercel routing and a scripted-flow test harness. It has no `/mcp` endpoint and no UI. **013a** is the pt-PT consent screen and sign-in continuation. **013b** is `/mcp`: the bearer gate, per-user scoping, rate limit, content-free logging, the `context` tool and live token-budget sources. **013c** is the connections list/revoke API behind 014's "Desligar Claude". Their designs are settled below. 014 now depends on 013a–c, and 015 and 022 on 013b (`docs/backlog.md`).

## Goal
Each member's own Claude (web and mobile, Pro or Free) must connect through OAuth and receive a token that works only at Prato's `/mcp`, only as that person, and can be revoked at any time. This item turns 011's Better Auth instance into an OAuth 2.1 authorization server that meets the MCP 2026-07-28 authorization spec and claude.ai's connector requirements (ADR-003). The whole flow is testable in CI without claude.ai.

## Acceptance criteria
- [ ] AC1 Plugins. `createAuth` appends `jwt({ disableSettingJwtHeader: true })`, `mcp({...})` and `cimd({ fetchClientMetadataResource, metadataProfile: 'mcp-2026-07-28' })`, sets `disabledPaths: ['/token']`, and never registers `oauthProvider()`. Options:
  - `scopes: ['prato', 'offline_access']`, with no `openid`/`profile`/`email`. There are no ID tokens, no UserInfo, no OIDC discovery, and no identity claims reach Claude.
  - `grantTypes: ['authorization_code', 'refresh_token']`; `resource` and `resources[0].identifier` = `<baseURL>/mcp` (011's static per-env `baseURL`) with `allowedScopes` as above; `loginPage` = 011b's sign-in route, `consentPage: '/autorizar'`.
  - Lifetimes: access 3600 s, refresh 30 days (renewed on each refresh), code 600 s; `refreshTokenReuseInterval: 0`. The JWKS private key stays encrypted with `BETTER_AUTH_SECRET` (default).
  - `opts.fetchClientMetadata` (default `@better-auth/cimd/node`) lets tests inject a stub, so tests never touch the network.
- [ ] AC2 AS metadata. `GET /.well-known/oauth-authorization-server/api/auth` (RFC 8414 path for issuer `<baseURL>/api/auth`) returns 200 with `issuer` and the `authorization_endpoint`, `token_endpoint`, `registration_endpoint`, `revocation_endpoint` and `jwks_uri` under it; `scopes_supported` ⊇ {`prato`, `offline_access`} with no `openid` (so Claude appends `offline_access` and gets a refresh token); `response_types_supported: ["code"]`, the two grants, `token_endpoint_auth_methods_supported` ∋ `"none"`, `code_challenge_methods_supported: ["S256"]`, `client_id_metadata_document_supported: true` and `authorization_response_iss_parameter_supported: true`. `/.well-known/openid-configuration/api/auth` returns a JSON 404.
- [ ] AC3 Protected resource metadata. `GET /.well-known/oauth-protected-resource` and `…/oauth-protected-resource/mcp` return the same body: `{ resource: "<baseURL>/mcp", authorization_servers: ["<baseURL>/api/auth"], scopes_supported: ["prato"], bearer_methods_supported: ["header"] }` (`resource_name` allowed, no `offline_access`). Both metadata routes send `cache-control: public, max-age=300`, set no cookie and no `Access-Control-Allow-Origin`, and make zero DB queries (spy driver), so discovery stays far under claude.ai's 10 s limit on a cold Neon.
- [ ] AC4 Routing. `buildConfig()` adds `^/\.well-known/(?:oauth-(?:authorization-server|protected-resource)|openid-configuration)(?:/.*)?$` → `/api` before `filesystem` (OIDC discovery is routed only so the function answers AC2's JSON 404 instead of the SPA's `index.html`). `createApp` becomes a root Hono app mounting `/api` (unchanged) and `/.well-known`; any other `/.well-known/*` path is a JSON 404 inside the function (on Vercel, paths outside the pattern fall through to the SPA). The 002/003 route tests and the `resolveRoute` property become "function iff the first segment is `api` or the path matches this pattern" (013b adds `/mcp`). 002b's SW denylist already covers these paths, and the CSP is unchanged.
- [ ] AC5 Redirect policy (pure, `server/auth/oauth-policy.ts`). `isAllowedRedirectUri(uri)` is true iff the URI is exactly `https://claude.ai/api/mcp/auth_callback`, or is `http://` on `localhost`, `127.0.0.1` or `[::1]` with any port and path and no query, fragment or credentials. It is wired as `validateRedirectUri: (u, reg, ok) => ok && isAllowedRedirectUri(u)`, so exact match against registered URIs still applies and only loopback ports vary. A rejected URI never gets a redirect: Better Auth's error page is shown and no code is issued.
- [ ] AC6 Clients.
  - **CIMD**: `isMetadataDocumentUrlAllowed` accepts only claude.ai's known client URLs (`CLAUDE_CIMD_CLIENT_IDS`, exact match; ADR-061) when the parsed `AuthConfig` environment (011, from `VERCEL_ENV`) is preview or production, and any public HTTPS URL locally. The SSRF-safe transport is always on. The policy is enforced at client resolution for every client id, whatever the request encoding (the CIMD discovery's `matches` requires it, and Better Auth asks `matches` before resolving), so a disallowed URL is an unknown client before any fetch or fetch permit (cimd's fetch budget is otherwise spent before its own policy): authorize redirects to `/autorizar?error=invalid_client`, token and revoke answer `invalid_client`, and `{ code: 'cimd_host_rejected', host }` is logged once per resolution with the host truncated to 253 characters. Every `POST /api/auth/*` body is capped at 16 KB (400 `invalid_request`) before it is read.
  - **DCR fallback**: `allowDynamicClientRegistration` and `allowUnauthenticatedClientRegistration`, `clientRegistrationDefaultApplicationType: 'infer'`, default scopes as AC1. `mountAuth` pre-checks `POST oauth2/register`: a `redirect_uris` entry failing AC5 gives 400 `{ error: "invalid_redirect_uri" }`; ≥ 50 DCR clients (non-URL `client_id`) created in the last 24 h gives 503 `{ error: "temporarily_unavailable" }`; the limit is 5 per 60 s per IP (Better Auth default, 011's DB store). CIMD is the primary path and is never capped. The cap is best effort: a rolling window so anonymous registrations cannot lock DCR for good, counted in Better Auth's `before` hook after the rate limiter (a throttled request runs no query) and not atomic with the insert, so concurrent requests may overshoot slightly. Bodies over 8 KB get 400 `{ error: "invalid_client_metadata" }` before parsing.
  - No client has `skip_consent`, and there are no `cachedTrustedClients`.
- [ ] AC7 CIMD flow. Given a stub document for `https://claude.ai/oauth/mcp-oauth-client-metadata` (synthetic content, redirect = the claude.ai callback) and user A:
  1. `GET /api/auth/oauth2/authorize` (PKCE S256, `state`, `resource=<baseURL>/mcp`, `scope=prato offline_access`) without a session returns 302 to `loginPage` with a signed query.
  2. Sign-in with that `oauth_query` continues to 302 `/autorizar?<signed>`.
  3. `POST oauth2/consent {accept:true}` with A's cookie returns `{ url }`: the callback with `code`, the same `state` and `iss` = issuer.
  4. `POST oauth2/token`, form-encoded with no secret (`code`, `code_verifier`, `redirect_uri`, `resource`), returns 200 `{ access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope }` with `no-store` and no `id_token`.
  5. The access JWS has header `typ: "at+jwt"`. Its claims: `iss` = issuer, `aud` = `"<baseURL>/mcp"` (string), `sub` = A's user id, `azp` = the client id, `scope ∋ prato`, `exp − iat = 3600`, and no email or name. It verifies against `/api/auth/jwks`.
- [ ] AC8 Rejections, each issuing no token: a missing `code_challenge`, or `plain`; a wrong verifier (`invalid_grant`); code reuse (`invalid_grant`, and the tokens from that code are revoked); `resource=https://prato.example/other` (`invalid_target`); a `redirect_uri` not in the document; a tampered `oauth_query` (`invalid_signature`); `accept:false`, which redirects with `error=access_denied`.
- [ ] AC9 Refresh. A form `refresh_token` grant with `resource` returns a new access token and a new refresh token. Reusing the old refresh token gives `invalid_grant` and revokes the family, so the new one fails too. It survives A's app sign-out (`offline_access`). After 30 idle days (fake clock) it gives `invalid_grant`.
- [ ] AC10 DCR flow. Registering `{ redirect_uris: ["http://127.0.0.1/callback"], token_endpoint_auth_method: "none", client_name }` returns 201, then AC7 completes with `http://127.0.0.1:51234/callback`. Registering with `https://evil.example/cb` gives 400.
- [ ] AC11 Paths. `AUTH_PATHS` gains exactly `GET oauth2/authorize`, `POST oauth2/consent`, `POST oauth2/token`, `POST oauth2/register`, `POST oauth2/revoke`, `GET oauth2/public-client` and `GET jwks`. Every other plugin route returns 404 even with a cookie: userinfo, introspect, end-session, continue, client/consent CRUD, `admin/*`, `rotate-*`, device, and JWT `/token`. 011a's origin guard exempts token, register and revoke (server-to-server, no `Origin`). `consent` keeps Better Auth's origin check: a cross-site `Origin` gives 403.
- [ ] AC12 ADR-003 checklist. Each bullet maps to a named test: CIMD + DCR fallback (AC2, AC6, AC10), PKCE S256 (AC2, AC8), exact redirect + loopback (AC5, AC10), form token endpoint (AC7), refresh rotation (AC9), `aud` = MCP URL (AC7), < 10 s (AC3), 401 + `WWW-Authenticate` (013b).
- [ ] Privacy:
  - B (same household) runs AC7 on the same CIMD client: B sees the consent step (consent is per user), B's token has `sub` = B, and a DB snapshot shows A's `oauth_*` rows unchanged.
  - A logger spy across AC7–AC10 shows no code, verifier, token, cookie, `oauth_query`, email or IP. Better Auth logs at `error` only.
  - Every new table is in `TABLE_SCOPE`: `'user'` where `user_id` is `NOT NULL` with an FK to `auth_user` `CASCADE` (consent, refresh token); otherwise `system`, with a reason (client, resource, client-resource, assertion, jwks, and opaque access tokens, which are unused because MCP tokens are resource-bound).
- [ ] pt-PT copy / a11y: N/A (consent UI is 013a). Token budget: N/A (no tool until 013b).

## Design
- **Domain (pure)**: none in 013. The policies are pure server functions in `server/auth/oauth-policy.ts`.
- **Auth**: `auth.ts` holds the plugins (AC1, AC6). `http.ts` holds `AUTH_PATHS` and the register pre-check, which counts clients via trusted `server/db/oauth-clients.ts`. `well-known.ts` serves AC2/AC3 via `oauthProviderAuthServerMetadata(auth)` and `mcp()`'s resource-metadata helper. `server/app.ts` becomes the root app, and `scripts/vercel-output.ts` gets the route.
- **DB**: `auth-schema.ts` is regenerated with the pinned CLI (models `oauth_*`, `auth_jwks`). Migration `--name oauth` is generated and create-only, so 010's lint is unchanged. `TABLE_SCOPE` gets the new entries.
- **Harness** (`server/auth/test/oauth-flow.ts`): `issueTestToken(app, user, { client: 'cimd' | 'dcr' })` runs AC7 via `app.request()` and returns `{ accessToken, refreshToken, clientId }`. 013a and 013b reuse it.
- **Files** (about 590 lines; generated schema, migration and lockfile excluded): `apps/app/package.json`; `server/auth/{auth,http,oauth-policy,well-known}.ts`, `server/auth/test/{harness,oauth-flow}.ts`, `server/auth/{oauth-policy,oauth-flow.contract,oauth-privacy}.test.ts`; `server/db/{auth-schema,scope,oauth-clients}.ts` and migrations; `server/{app,app.test}.ts`; `scripts/{vercel-output,vercel-output.test,serve-output.test}.ts`. Docs: `decisions.md`, `domain-model.md`, `RUNBOOK.md`, `backlog.md`, `progress.md`.
- **ADR "MCP OAuth"** (next free number, lands in this PR):
  - `mcp()` + `cimd()` + `jwt()` with no OIDC; one `prato` scope plus `offline_access`.
  - Access tokens 1 h, refresh 30 days sliding with strict rotation.
  - The redirect allowlist; CIMD limited to claude.ai outside local; DCR as a capped fallback.
  - 013b's grant gate (immediate revocation without introspection), and the stateless MCP lane with legacy support.
  - Per-user `/mcp` limits in `auth_rate_limit`. No CORS.
  - Dependencies: `@better-auth/{mcp,cimd,oauth-provider}` pinned to the `better-auth` minor; `@modelcontextprotocol/server` v2 and `zod` (013b); `@modelcontextprotocol/client` v2 (dev, 013b).

### Decided for 013a (consent screen + sign-in continuation, critical)
- **Server**: `GET /api/oauth/consent-info?<signed query>` (session required) verifies the query with `verifyOAuthQueryParams` (secret from `auth.$context`). It returns `{ client: { host, name, known }, redirectHost, loopback, scopes }`, where `known` means an allowlisted CIMD host. A bad or expired query gives 400 `{ code: "OAUTH_REQUEST_INVALID" }`. Only verified data is rendered, and `logo_uri` is never hotlinked.
- **SPA `/autorizar`** (catalog keys `oauth.*`):
  - `h1` "Dar acesso ao Prato?". Then "Pedido de **{host}**" (or "Claude (claude.ai)" if `known`, otherwise followed by "Identifica-se como «{name}»"), and "A resposta vai para {redirectHost}."
  - Body: "Vai poder ver e alterar, em teu nome, o que vês na app: planos, refeições, registos e lista de compras." · "Os dados de saúde da outra pessoa da casa nunca são partilhados." · "Só aceites se foste tu que acabaste de pedir esta ligação."
  - If `loopback`: "Esta ligação entrega o acesso a um programa neste dispositivo. Só aceites se o abriste tu."
  - **Permitir** / **Recusar**, and the footnote "Podes desligar quando quiseres em Eu → Ligar ao Claude."
  - Invalid state: "Este pedido expirou ou não é válido. Volta ao Claude e tenta ligar de novo."
  - Better Auth's `errorURL` is `/autorizar` (set in 013): an authorization request with a rejected `redirect_uri`, an unknown client or another unredirectable error lands on `/autorizar?error=<code>` with no signed query. 013a renders the invalid state for it (never the raw `error_description`), with an e2e for a bad `redirect_uri`.
- **Consent call**: `authClient.oauth2.consent({ accept })`, then a `location` assignment to the returned `url`. Never a `<form>` POST: CSP `form-action 'self'` blocks a form submission that redirects to claude.ai. `frame-ancestors 'none'` blocks clickjacking.
- **Sign-in continuation**: 011b's auth client adds `oauthProviderClient()`. With a signed query present, Entrar forwards it and skips its own `next` redirect.
- **UI rules**: loading, invalid, error and offline states; focus on the `h1`; 44 px; 360 px; axe clean.
- **E2E** (Playwright, 011b's DB-backed local server): a DCR test client with the claude.ai callback, where `page.route('https://claude.ai/**')` captures `code` and `iss`. It also covers deny (`access_denied`), a tampered query (the invalid copy) and the signed-out path through Entrar.
- **Review amendments (2026-12-02, ADR-064)**:
  - *Whose account*: the screen shows "Ligado como {name}" (the signed-in person's own display name from `/api/me`, never the email; ADR-031-compatible) and a 44 px "Não és tu?" action that signs out and returns to `/entrar?<same signed query>`. Permitir/Recusar re-fetch `/api/me` first; if the person changed, no consent is sent and the screen re-renders with the new name; if the session is gone, Entrar continues the request. A 401 from consent also goes to Entrar.
  - *Client label*: consent-info returns `{ client: "claude" | "claudeLocal" | "unverified", redirectHost, loopback, scopes }`. Only the exact pinned CIMD ids are labelled "Claude (claude.ai)", and with a loopback redirect "Claude Code (no teu computador)". Every other client is "uma aplicação não verificada"; its registered name and redirect list never reach the screen (a DCR client could list claude.ai's callback first or call itself "Claude"). This supersedes `{ host, name, known }` and "Identifica-se como «{name}»" above.
  - *Errors*: `/autorizar?error=temporarily_unavailable` shows "Não foi possível ligar agora" (warning); every other code shows the invalid copy. Both have an "Ir para o Prato" link. "A enviar…" is visible while pending.
  - *Client*: `oauthProviderClient()`'s page-query fetch plugin is removed (a junk `?sig=…&ba_param=…` broke sign-out); Entrar and Criar conta send the signed part of the page query as `oauth_query`, and consent sends exactly the query consent-info verified. The sign-in continuation must be same-origin.

### Decided for 013b (`/mcp` endpoint + `context` tool, critical)
- **Endpoint**: `POST /mcp` (Vercel route `^/mcp$` → `/api`); `GET` and `DELETE` return 405. It uses `createMcpHandler(build, { legacy: 'stateless', responseMode: 'json', maxRequestBodySize: 262144 })`, which serves both 2026-07-28 and 2025-era clients, since claude.ai's 2026-07-28 rollout is unconfirmed.
- **Gate**, all before the SDK:
  1. An untrusted `Origin` gives 403.
  2. `requireMcpAuth(auth, …, { resource, requiredScopes: ['prato'], challengeScopes: ['prato'] })`, also requiring header `typ: at+jwt` and `azp` (add an explicit check if the pinned version does not).
     - No token or a bad token gives 401 `WWW-Authenticate: Bearer resource_metadata="<baseURL>/.well-known/oauth-protected-resource/mcp", scope="prato"`, plus `error="invalid_token"` when a token was sent, with a JSON-RPC error body.
     - A missing scope gives 403 `insufficient_scope`.
  3. `resolveMcpPrincipal(db, claims)` (`server/db/mcp-principal.ts`, one query) requires that the user exists and is allowlisted, and that a consent for (`sub`, `azp`) includes `prato` with `createdAt ≤ iat`. Otherwise it gives 401 `invalid_token`. This makes revocation immediate despite local JWT verification.
  4. The per-user limit: 60 per minute, as an atomic upsert on `auth_rate_limit` key `mcp:<sub>`. Over it gives 429 with `Retry-After` and JSON-RPC `rate_limited`. `resolveScope(db, sub)` comes after it and is lazy (memoised, run only by tools that touch data). Only `content-type`, `accept` and `mcp-*` headers are forwarded to the SDK, never `authorization` or `cookie`.
- **Tools**: a fresh `McpServer` per request; tools close over `{ sdb, clock }` only. No token or `Db` enters `server/mcp/**`, which stays under 012's lint boundary.
  - Inputs are strict zod, so `personId`, `householdId` and `userId` are unknown keys and give invalid params. Headers are ignored.
  - No household gives `isError: true` with `{ error: "no_household" }`, not a 403 (which Claude treats as terminal).
- **`context`**: `readOnlyHint` and `idempotentHint` true, `openWorldHint` false; input `{ detail?: 'brief' | 'full' }`, where `full` equals `brief` until later items extend it.
  - Output is one text block of compact JSON from domain `renderContextDigest(contextDigest({ now, timeZone: 'Europe/Lisbon', me, household, others }))` in `packages/domain/src/context/digest.ts`.
  - Digest v1: `{ v, today, tz, me: { name, role }, household: { name, others: [names] }, plan: null, week: null, pending: [] }`, with no ids. Brief is ≤ 500 tokens at max fixture sizes.
- **Logging**: one line per request, `{ evt: 'mcp', rpc, tool, status, ms }`. Never arguments, results, ids, the client id, tokens or IPs. Errors log `err.name` only (012 AC10).
- **Budget**: `budget-sources.ts` (003) uses an in-memory client: SDK v2 `Client` + `StreamableHTTPClientTransport` whose `fetch` is bound to `app.request`, with a token from `issueTestToken`. It runs `tools/list`, and `context` brief on max-size synthetic fixtures (60-character names, 80-character household).
- **Docs and manual check**: `docs/mcp-tools.md` gets the auth section (401/403/429) and the `context` contract. In the PR, run MCP Inspector (proxy mode) against `pnpm dev` at `http://localhost:5173/mcp` with a loopback redirect and a synthetic account, showing `tools/list` and `context`.
- **Privacy tests** (A and B in H1, C in H2): each digest shows only its own `me` and that household's display names; C's has nothing from H1; forged arguments and headers have no effect; B keeps working after A's grant is revoked.

### Decided for 013c (connections API, critical)
- **Data**: `server/db/oauth-grants.ts` is trusted code exposed as `c.var.grants`, bound to the session user.
  - `list()` returns `[{ id, clientHost, clientName, since }]`. The host is the `client_id` URL host (CIMD) or the first redirect URI host (DCR).
  - `revoke(id?)` runs one transaction that deletes the consent(s) and revokes every refresh token (and opaque access token) for that user and client.
- **API**: `GET /api/me/claude` returns `{ connections }`. `DELETE /api/me/claude/:id` and `DELETE /api/me/claude` (all) return 204 and are idempotent. An unknown id or another user's id gives the same 404 `{ code: "NOT_FOUND" }`. Session required, origin guard, `no-store`.
- **Effect**: the next `/mcp` call with an unexpired access token gets 401 from 013b's gate, and the next refresh gets `invalid_grant`. Reconnecting creates a new consent, and old JWTs stay rejected because their `iat` is earlier than its `createdAt`.
- **Privacy**: A's list and revoke never show or touch B's rows (snapshot diff).

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs):
  - `isAllowedRedirectUri` matches its grammar exactly. Lookalikes are rejected: `claude.ai.evil.com`, a trailing `/`, a query, `http://claude.ai`, userinfo, `127.1`, `https://localhost`.
  - The CIMD predicate rejects non-HTTPS, credentials, fragments, and any URL other than claude.ai's known client URLs outside local.
  - 013b domain: `renderContextDigest` is deterministic, ≤ 1,200 characters for all valid inputs, contains no input id, and `today` is the Lisbon date (fixed DST-boundary cases).
- **Contract tests** (pglite, `app.request()`): AC2–AC11 and Privacy in `oauth-flow.contract.test.ts` and `oauth-privacy.test.ts`, with exact headers and bodies. The JWT is verified with `jose` against the served JWKS. AC4 is covered in `vercel-output.test.ts` and `serve-output.test.ts`.
- **E2E**: none in 013. CI never needs claude.ai: the scripted flow covers the AS, 013a's Playwright run covers the screens, and 013b's in-memory client covers `/mcp`.

## Out of scope
- 013a–c (above) and 014 (the guide and "Desligar Claude" UI); 015 (`McpUsage` logging).
- Key rotation, required DPoP, `private_key_jwt`, OIDC, device grant.
- Cleanup of expired OAuth rows and stale DCR clients; CORS for browser MCP clients.

## Risks / notes
- **Owner steps** (no secret, env change or cost):
  1. Approve 013 and 013a–c.
  2. After the M1 `develop → main` merge, each member adds a custom connector in claude.ai (Customize → Connectors → Add custom connector) with `https://<production host>/mcp`, signs in and taps Permitir. The partner's Free plan allows exactly one custom connector. Previews are behind Deployment Protection, so claude.ai cannot reach them.
  3. Optional: the local MCP Inspector check.
- **The `baseURL` trap**: the issuer and `aud` derive from `baseURL`. A new production domain, or a rotated `BETTER_AUTH_SECRET` (which encrypts the JWKS key), invalidates every token, and both members must reconnect.
- **Consent phishing**: anyone can start a claude.ai flow and send the authorize link, and PKCE cannot help. The controls are the consent copy ("Só aceites se foste tu…") and 013c revocation.
- **Shared egress**: all Claude traffic comes from `160.79.104.0/21`, so Better Auth's per-IP OAuth limits (token: 20 per minute) are shared by both members. That is fine for two people, and it is why `/mcp` limits per user.
- **Vendor drift**: Better Auth 1.7→1.8, the SDK v2 `legacy` lane, and claude.ai's CIMD URL (unconfirmed) may change. The ACs fix behaviour, not internals. If claude.ai's CIMD host is not `claude.ai`, the `cimd_host_rejected` log names it; extend the list by an ADR amendment.
- **Bundling**: esbuild must bundle the plugins, `@better-auth/cimd/node` (`dns`/`tls`) and the SDK with no `external`. 002's smoke test proves it.
- **Sources**: MCP authorization 2026-07-28 (https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization; RFC 9728, 8707, 9207, CIMD draft-00) · Claude connector auth (https://claude.com/docs/connectors/building/authentication, https://claude.com/docs/connectors/building/lazy-authentication) · Better Auth (https://better-auth.com/docs/plugins/mcp, /docs/plugins/cimd, /docs/plugins/oauth-provider/tokens, /docs/plugins/oauth-provider/sign-in-flow) · MCP SDK v2 (https://ts.sdk.modelcontextprotocol.io/v2/api/@modelcontextprotocol/server/server/createMcpHandler.html) · Free plan, one custom connector (https://support.claude.com/en/articles/11175166).
