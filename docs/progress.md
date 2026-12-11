# Progress log

plan: max   <!-- set to `pro` after downgrading Claude; the feature workflow reads this -->

| date | item | status | PR | rounds | open findings |
|---|---|---|---|---|---|
| 2026-11-29 | 001 toolchain scaffold | done | https://github.com/a-sac/prato/pull/6 | 3 | 0 (7 nits deferred) |
| 2026-11-29 | 002 app shell foundation | done | https://github.com/a-sac/prato/pull/9 | 3 | 0 (security headers fixed; 14 nits deferred) |
| 2026-11-29 | 002a shell navigation | done | https://github.com/a-sac/prato/pull/13 | 3 | 3 a11y should-fix → follow-up fix/002a-a11y |
| 2026-11-29 | 002b PWA | done | https://github.com/a-sac/prato/pull/15 | 3 | 1 should-fix → PR 16 |
| 2026-11-29 | 003 CI e2e | done | https://github.com/a-sac/prato/pull/17 | 3 | 0 (dependabot cooldown fixed) |
| 2026-11-29 | 029 household context (read side) | done | https://github.com/a-sac/prato/pull/22 | 3 | 0 |
| 2026-11-30 | 029a household context write side | done | https://github.com/a-sac/prato/pull/24 | 3 | 2 security should-fix → fix/029a-label-validation |
| 2026-11-30 | 010 db core schema | in review | (branch feat/010-db-core-schema) | 1 | 0 |
| 2026-11-30 | 010a db on Neon | in review | (branch feat/010a-db-neon) | 1 | 0 |
| 2026-11-30 | 020 PlanRules model, validation, tolerance | in-review | – | 1 | – (versions split to 020a) |
| 2026-11-30 | 020a PlanRules versioning + plain-text rule | in-review | (branch feat/020a-plan-rules-versioning) | 1 | – |
| 2026-11-30 | 021 food catalog model, validation, mapping | in-review | – | 1 | – |
| 2026-11-30 | 026 recipe model (pure domain, allergen map) | in-review | (branch feat/026-recipe-model) | 1 | – |
| 2026-11-30 | 025 supplements domain (pure) | in-review | (branch feat/025-supplements) | 1 | – |
| 2026-11-30 | 011 auth server (Better Auth, allowlist, sessions, rate limits) | in-review | (branch feat/011-auth-server) | 1 | – |
| 2026-11-30 | 021a food import scripts + Ciqual subset | in-review | (branch feat/021a-food-import) | 1 | – (INSA refs deferred to 021b) |
| 2026-11-30 | 011a session context (requireSession, origin guard, person.user_id, /api/me) | in-review | (branch feat/011a-session-context) | 1 | – |
| 2026-11-30 | 030 domain planner core (validation, needs, fit, cells, eligibility, checkWeek) | in-review | (branch feat/030-domain-planner) | 1 | – |
| 2026-11-30 | 025a derived targets (pure) | in-review | (branch feat/025a-derived-targets) | 1 | – |
| 2026-11-30 | 030a generateWeek (seeded greedy search, quotas, relaxation, explanations) | in-review | (branch feat/030a-generate-week) | 1 | – |
| 2026-11-30 | 011c e2e and dev auth harness (synthetic API, per-test IP, never shipped) | in-review | (branch feat/011c-auth-e2e-harness) | 1 | – (PGlite leak marker narrowed to `@electric-sql/pglite`, ADR-049) |
| 2026-11-30 | 012 household privacy core (scopedDb, requireScope, db boundary lint, household create/read) | in-review | (branch feat/012-household-privacy) | 1 | – |
| 2026-11-30 | 030b personal slots (plan equivalents or tagged recipes, group count rules, no-plan people, checkPersonal) | in-review | (branch feat/030b-personal-slots) | 1 | – |
| 2026-12-01 | 011b Entrar, auth client, `_app` guard with safe `next` | in-review | (branch feat/011b-sign-in-screens) | 1 | – (ADR-053) |
| 2026-12-01 | 012a household invites (hashed single-use link, create/revoke/accept, uniform INVITE_INVALID, INVITE_PENDING) | in-review | (branch feat/012a-household-invites) | 1 | – (privacy diff tested for D joining H2 and, with B's seat freed, H1; ADR-054) |
| 2026-12-01 | 012b sharing prefs, visibleFacets, projection, trend, PATCH /api/me/sharing, owner rename | in-review | (branch feat/012b-visibility-prefs) | 1 | – (ADR-055) |
| 2026-12-01 | 029b household context persistence + API (jsonb docs, CAS on rev, four routes, privacy contract tests) | in-review | (branch feat/029b-household-context-api) | 1 | – (ADR-056) |
| 2026-12-01 | 011d Criar conta, Eu → Conta, sign-out | in-review | (branch feat/011d-create-account-sign-out) | 1 | – |
| 2026-12-01 | 031 per-person servings (components from plan equivalents, kitchen rounding, cook totals, private compliance, facet maps) | in-review | (branch feat/031-per-person-servings) | 1 | – (ADR-058) |
| 2026-12-01 | 026a household recipe repertoire: `recipe` table (migration 0007), `/api/recipes` list/get/create/update (rev CAS)/archive/restore, catalog + allergen loader | in-review | (branch feat/026a-recipe-repertoire-api) | 1 | – (ADR-059) |
| 2026-12-02 | 025b estimated targets domain (BMR hull, PAL + session MET energy, protein g/kg, BMR floor, review snapshot) | in-review | (branch feat/025b-measurements-estimated-targets) | 1 | – (ADR-060; body-fat recency per ADR-038) |
| 2026-12-02 | 013 MCP OAuth authorization server (jwt + mcp + cimd, PKCE S256, redirect allowlist, DCR cap, discovery, oauth_* tables, scripted-flow harness) | in-review | (branch feat/013-mcp-oauth) | 1 | – (ADR-061; consent forced on every authorization) |
| 2026-12-02 | 013b `/mcp` endpoint (SDK v2 stateless + legacy lane, bearer gate with `typ`/grant/allowlist checks, per-user 60/min limit, content-free logging, `context` tool + domain digest v1, live token-budget sources) | in-review | (branch feat/013b-mcp-endpoint) | 1 | – (ADR-061 amendment; MCP Inspector check left to the owner) |
| 2026-12-02 | 012d peer read capability (`sdb.peer.select` / `sdb.peer.trend`, exhaustive `PEER_CATEGORY`, read-only, one statement per read) | in-review | (branch feat/012d-peer-read-capability) | 1 | – (ADR-062) |
| 2026-12-02 | 013a consent screen (`/autorizar` pt-PT, verified `GET /api/oauth/consent-info`, loopback warning, invalid/error/offline states) + OAuth sign-in continuation in Entrar | in-review | (branch feat/013a-consent-screen) | 2 | – (browser client: `oauthProviderClient()`, default redirect fetch plugin off so screens navigate explicitly via `leavePage`; router search params made lossless (ADR-064) after e2e showed the router broke the signed query; e2e Chromium projects run locally against system Chrome, WebKit only in CI (Playwright ships no browsers for macOS 13)) |
| 2026-12-02 | 012c household onboarding (`me.household`, `_app` household guard, `_onboarding` layout, Criar casa, Aceitar convite with the token only in `sessionStorage`, shared `useSignOut`, harness seeds A+B household and D/E/F without) | in-review | (branch feat/012c-household-onboarding) | 1 | – (ADR-063 implementation notes) |
| 2026-12-02 | 013c Claude connections API (`GET`/`DELETE /api/me/claude`, revoke one/all in one transaction, verified `client` label, privacy snapshot tests) | in-review | (branch feat/013c-claude-connections-api) | 1 | – (ADR-061 amendment) |
| 2026-12-03 | 012e Eu → Casa (members by name only, owner invite link shown once with copy/Web Share, new link, cancel via React Aria alert dialog, owner rename; create/accept continue to `/eu/casa`) | in-review | (branch feat/012e-household-members-invite-link) | 1 | – (ADR-063 012e notes; `react-aria-components` 1.23.0 pinned; WebKit e2e only in CI) |
| 2026-12-04 | 012f Eu → Casa → "O que partilho" (7 native switches + Medidas radios, save on change with revert on failure and no request offline, neutral notes, the other member's shared diet categories read-only in their row) | in-review | (branch feat/012f-sharing-switches) | 1 | – (ADR-063 012f notes; no server or MCP change) |
| 2026-12-05 | 014 Eu → Ligar ao Claude (connector URL + copy, claude.ai steps, privacy note, own connections with Desligar / Desligar todos, no dialog) | in-review | (branch feat/014-connector-guide) | 1 | – (ADR-065; no server or MCP change; shared `BackToEu` now exact-active so only the Eu tab is `aria-current`; reconnect refetch done in the list because Query skips errored queries without data) |
| 2026-12-07 | 014a Install-to-home-screen hint (Hoje card + Eu "Instalar a app" row; `beforeinstallprompt` on Chromium, Partilhar steps on iOS; device-level dismissal; `useInstallHint` store with injected env) | done | PR #72 | 2 | – (ADR-065; client-only, no dependency; workflow cut short by machine load, branch repaired without force-push; requirements review fixes in 2905f22: focus restore, caught prompt rejection, Eu row "menu" mode after a declined prompt) |
| 2026-12-07 | 014b Connections list drops the revoked row locally (setQueryData before invalidate) so a failed refetch keeps a correct list | done | PR #73 | 3 | – (UI only; no API, MCP or i18n change; status set before the un-awaited refetch; workflow stopped after its local gate stalled, CI was the gate — led to PR #74) |

Note (012c): develop → main must not ship 012c without 012e and 012f. The Aceitar convite privacy copy points to Eu → Casa, which those items build.
| 2026-12-07 | 026b Receitas da casa list + detail (accent-insensitive search, Contém line fail-closed, Bimby toggle per device, archived/not-found/offline states, Eu row + Semana link) | done | PR #75 | 3 | 1 should-fix (e2e axe dark + keyboard order on the list) moved to 026c; first run on the CI-gated workflow (ADR-066) |
| 2026-12-07 | 029c Rotina da casa: Equipamento + Presenças habituais (save-on-change with domain overlay, serialised writes, strict parser drops `week`) | done | PR #77 | 3 | – (ADR-068; 0 open findings) |
| 2026-12-07 | 029d Rotina da casa: Ritmo de cozinha + Quem cozinha (rhythm kind, batch days, fridge, freezer; cook and minutes per meal) | done | PR #79 | 3 | 1 should-fix (e2e persistence check can be skipped) moved to 029e; ADR-070 |
| 2026-12-07 | 026c Adicionar receita (fast create flow: name, doses, meals, times, effort, protein, ingredients with pt-PT quantities and allergen choice when unlinked, steps; domain issue codes as pt-PT messages; 026b e2e gaps closed) | done | PR #76 | 3 | 1 should-fix closed by a contract test (0f1d7bd: catalog allergens win over an explicit "none"; no server change needed); ci.yml e2e timeout 15→25 min bundled and accepted (slow apt mirror) (ADR-069) |
| 2026-12-07 | 033c Semana screen (this/next week, one card per day, attendance chips, Novo/Rápido badges, Gerar semana, proposal banner + Aprovar semana, regenerate confirm, polling) built against a fake WeekApi per the 033b contract | done | PR #78 | 3 | 3 should-fix → 033c1 (approve status copy; 404 shim and Gerar button until 033b). Not releasable before 033b (ADR-067) |
| 2026-12-08 | 026e Editar receita (form prefilled from the stored recipe, carried fields kept, rename drops foodId, stale/archived notices with reload) | done | PR #81 | 3 | 1 should-fix (AC11 outcomes untested on the edit screen) moved to 026f; ADR-071 |
| 2026-12-08 | 026f Recipe editor details (equipment, tags, breakfast/snack as meals, notes, source, step order, weight per unit; AC11 edit-screen tests) | done | PR #83 | 1 | ADR-073; Bimby section moved to 026g |
| 2026-12-08 | 029e Rotina da casa: "Fora do habitual" (this/next week, one-off attendance per member and meal, "Pouco tempo", Repor; week parser keeps only weekStart, never reads `own`; 029d e2e reload check can no longer be skipped) | done | PR #82 | 2 | – (ADR-072; 0 open findings; private "Doente" split to 029g, awaiting approval #80) |
| 2026-12-08 | 029f Rotina da casa: "Férias e ausências" (list, add with client-minted id, remove with Desfazer; `write` `onSaved`, `SectionStatus` undo, date `TextField`) | done | PR #89 | 3 | 2 should-fix fixed in a follow-up chore PR (hard-coded pt-PT in context/modes.ts; AC6 retry-id test); ADR-080 |
| 2026-12-08 | 022a Plan import storage (`plan_rules_version` table, one draft + one active per person DB-enforced, create-only migration 0009; storage layer; strict input parser; domain mapping that labels imported targets `dietitian`; plan digest) | done | PR #84 | 2 | – (critical, owner-approved ADR-022; 0 open findings) |
| 2026-12-08 | 022b `plan_rules` MCP tool (get, save_draft; no activate path), `importar-plano` prompt from the pt-PT catalog, caller's plan line in `context`, narrowed MCP `transaction`, max-cap token-budget samples, contract/privacy tests | done | PR #86 | 3 | – (critical, owner-approved ADR-022; 0 open findings; ADR-076: 16 issues per response to fit the 800-token budget) |
| 2026-12-08 | 026d Remover receita (inline Desfazer, no timer), Repor receita on an archived recipe and in the editor's RECIPE_ARCHIVED notice, lifecycle failure copy, offline state | done | PR #91 | 1 | – (ADR-081; 0 open findings; autocomplete split to 026h) |
| 2026-12-08 | 029f review follow-up: "{dia} de {ano}" moved to the catalog; AC6 retry-id test now fails on re-minting | done | PR #90 | 1 | – |
| 2026-12-08 | 031b Usual portion per person (`person.portion_scale` expand-only migration 0010, `parsePortionPref` / `toPortionPref`, own-row `GET`/`PATCH /api/me/portion`, "Porção habitual" control in Eu with save on change and held re-read) | done | PR #94 | 3 | – (ADR-082; app-only, no MCP change) |
| 2026-12-08 | 026h Lazy food autocomplete in the recipe editor (React Aria ComboBox via React.lazy, lazily loaded catalog index, catalog-matched rows show catalog allergens and send no contains, bundle budget test) | done | PR #92 | 3 | 5 should-fix fixed in a follow-up PR (no hidden `contains` on catalog rows, retry a failed lazy load, pt-PT list format, edit-screen tests) (ADR-083) |
| 2026-12-08 | 026h review follow-up: declared extra allergens kept on catalog rows and shown ("Também marcado por vocês", clear button), failed lazy load retried, pt-PT list format, edit-screen tests; ADR-083 amended | done | PR #93 | 2 | – |
| 2026-12-08 | 029h Rotina da casa: "Eventos que se repetem" (list, add, remove with Desfazer; `occursOn`/`nextOccurrence`; busy-event lines in "Fora do habitual") | done | PR #95 | 2 | ADR-084 |
| 2026-12-09 | 025f Supplements persistence + API (person-scoped `supplement` + `supplement_log`, `/api/me/supplements*`, partner gets an identical 404, privacy tests) | done | PR #96 | 3 | – (critical, approved ADR-039; 0 open findings) |
<<<<<<< HEAD
| 2026-12-11 | 023a Plan review domain (`diffPlanRules`, `applyPlanEdit` one-part edits with label keeping and `app-entry` estimates, `toDraft*` projections, `EMPTY_PLAN`, exported `labelTarget`) | done | PR pending | – | – (critical, approved ADR-075) |
=======
| 2026-12-09 | 025h Supplements over MCP (`log` tool, `supplement` action; `context` supplement counts, full entries) | in-review | (branch feat/025h-supplements-mcp) | 1 | – (critical; ADR-088, `log` def budget 280) |
>>>>>>> origin/develop
