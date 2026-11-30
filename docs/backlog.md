# Backlog

Statuses: `todo` → `specced` → (`awaiting-approval` → `approved` if critical) → `in-review` → `done` · also `blocked (#issue)` / `failed`.
The `/build-v1` loop works through it in order, respecting `deps`. Each item is meant to fit in one PR (≤ ~600 changed lines); the planner splits bigger ones.

## M0 — Setup (owner + Claude, tonight)
| id | title | deps | critical | status | notes |
|---|---|---|---|---|---|
| 000 | Repo, harness, docs, CI skeleton | – | no | done | github.com/a-sac/prato |
| 001 | Toolchain + workspace scaffold (pnpm, TS strict, ESLint, Prettier, Vitest, lefthook+gitleaks, `pnpm check`) | 000 | no | done | domain + app packages build/test green on empty code; after merge, open a `needs-you` issue asking the owner to add the `lint · typecheck · test · build` required check (agents never change repo settings) |
| 002 | App shell foundation: Vite React + Tailwind v4 design tokens + fonts + shadcn init + i18n pt-PT catalog + Hono `/api/health` on Vercel (Build Output API) | 001 | no | done | deploy preview works; `/api/health`; split from the original 002 (see spec) |
| 002a | Shell navigation: TanStack Router/Query, bottom nav (Hoje/Semana/Compras/Eu), placeholder screens, loading/empty/error/offline/404 states, skip link, 360px | 002 | no | done | split from 002 |
| 002b | PWA: vite-plugin-pwa manifest (pt-PT from catalog), icons, service worker (`/api` denylisted), update flow | 002 | no | done | split from 002 |
| 003 | CI: Playwright + axe smoke on Vercel preview, CodeQL, Dependabot config, token-budget test scaffold | 002a | no | done | preview may need a Deployment Protection bypass secret (owner); after 010 only `develop`/`main` get Vercel previews, so target the develop preview post-merge or a local server in CI |

## M1 — Foundations
| id | title | deps | critical | status | notes |
|---|---|---|---|---|---|
| 010 | DB: Drizzle + pglite tests + migration safety CI job; core schema (household, person, profile) + table scope registry; preview deploys limited to `develop`/`main` | 002 | yes | done | expand-only migrations; split from the original 010 (see spec) |
| 010a | DB on Neon: runtime client, `db` in `/api/health`, guarded `db:migrate` in the Vercel build (production = `main`, preview = `preview/develop` branch, `deploy_target` guard), `fra1` region | 010 | yes | done | split from 010; strategy decided in spec 010; no GitHub secret |
| 011 | Auth server: Better Auth email+password, 2-email allowlist (env `ALLOWED_EMAILS`), sessions, secure cookies, CSRF, DB rate limiting, `/api/auth/*` path allowlist, `auth` in `/api/health` | 010a | yes | done | split from the original 011 (see spec); auth tables only, create-only migration |
| 011a | Session context: `requireSession` (+ allowlist re-check), same-origin guard for mutating `/api/*`, `person.user_id` nullable + unique (expand-only; migration lint allows constraints on a column added in the same file), `GET /api/me`, person privacy tests | 011 | yes | approved | split from 011 |
| 011b | Sign-in/up screens pt-PT (Entrar / Criar conta), auth client, route guard with safe same-origin `next`, sign-out in Eu; 44px, 360px, axe; e2e | 011, 011a, 002a, 011c | yes | approved | split from 011; maps 011's `{ code }` errors to catalog strings |
| 011c | E2E and dev auth harness: in-process test API on an in-memory DB with synthetic users (A, B, unregistered allowlisted C), per-test client IP so real rate limits stay on, never shipped (build check fails if bundled); `pnpm dev` works offline | 011a | yes | approved | designed in docs/specs/011b-sign-in-screens.md; lands before 011b |
| 011d | Criar conta screen, Eu → "Conta" (name, email, "Terminar sessão" clearing the data cache), two-user e2e journey | 011b | yes | approved | designed in docs/specs/011b-sign-in-screens.md |
| 012 | Household privacy core: `scopedDb` capability layer (own/shared rows, member projections), `resolveScope` + `requireScope`, server db import-boundary lint, `POST`/`GET /api/household`, `household` in `/api/me`; property tests | 011a | yes | approved | split from the original 012 (see spec); no migration; 013 reuses `resolveScope` + `scopedDb` |
| 012a | Household invites: `household_invite` (hashed single-use token, 72 h, bound to an allowlisted email), create/revoke/accept API with uniform `INVITE_INVALID`, `INVITE_PENDING` guard, domain `inviteStatus` + `can(role, action)` | 012 | yes | approved | split from 012; design decided in spec 012; create-only migration |
| 012b | Sharing prefs per person (ADR-020 + ADR-033): meal names and portions (default on); plan, goals, logs, supplements, training (default off); measurements off / trend / full (default off); `visibleFacets` + exhaustive `FacetMap` (incl. never-crossing `self`); `PATCH /api/me/sharing` (own row, app-only, not via MCP); household rename (owner) | 012 | yes | approved | split from 012; design decided in spec 012; consumers 030/031/033/040/042, audited by 044 |
| 012d | Peer read capability: read-only `sdb.peer.select` / `sdb.peer.trend` for categories the subject shared, exhaustive `PEER_CATEGORY` registry; same path for the app and MCP (`who`: me or partner) | 012b | yes | approved | designed in 012b spec (ADR-033) |
| 012c | Household screens pt-PT: Criar casa, Aceitar convite (`/convite#token`), Eu → Casa (members, invite link copy/share/cancel, sharing switches), no-household guard; 44px, 360px, axe; e2e with two contexts | 012a, 012b, 011b | no | todo | split from 012; design decided in spec 012 |
| 013 | MCP OAuth 2.1 authorization server: Better Auth `jwt` + `mcp()` + `cimd()` (CIMD for claude.ai, capped DCR fallback), PKCE S256, `prato` + `offline_access` scopes, `aud` = `<baseURL>/mcp`, AS + protected-resource metadata, redirect allowlist, `oauth_*` tables, scripted-flow harness | 012 | yes | approved | split from the original 013 (see spec); ADR-003 checklist; create-only migration |
| 013a | Consent screen pt-PT (`/autorizar`, verified `consent-info`, loopback warning) + sign-in continuation in Entrar; 44px, 360px, axe; Playwright e2e with captured claude.ai callback | 013, 011b | yes | approved | split from 013; design decided in spec 013 |
| 013b | `/mcp` endpoint (SDK v2 `createMcpHandler`, stateless + legacy lane), bearer gate (401/403 `WWW-Authenticate`, grant check for immediate revocation), `resolveScope` + `scopedDb`, per-user rate limit, content-free logging, `context` tool + domain digest, live token-budget sources | 013, 012 | yes | approved | split from 013; design decided in spec 013; test with MCP Inspector |
| 013c | Claude connections API: `GET`/`DELETE /api/me/claude` (list, revoke one/all: consent + refresh tokens) | 013b | yes | approved | split from 013; design decided in spec 013; backs 014's "Desligar Claude" |
| 014 | Connector guide screen (Eu → "Ligar ao Claude", incl. "Desligar Claude" via 013c) + install-to-home-screen onboarding step | 013a, 013b, 013c, 002b | no | todo | |
| 015 | Token-budget CI test live for MCP tools + per-user MCP usage logging | 013b | no | todo | ADR-004 |

## M2 — Plan rules, food data & recipes
| id | title | deps | critical | status | notes |
|---|---|---|---|---|---|
| 020 | Domain: PlanRules model (slots, exchange groups/equivalents, daily targets, rules, tolerance), validation | 001 | yes | done | pure + property tests; version lifecycle split to 020a by the spec's size rule (ADR-025); AC9–AC11 + version privacy are met only when 020a merges, so 020 is not done until then |
| 020a | PlanRules versioning (`saveDraft`, `activateDraft`, immutability; AC9–AC11 and the versions half of Privacy, property test P6) + reject control/format/bidi/NUL characters in plan free text (plain-text rule as in 029a) | 020 | yes | done | owner-approved with 020 (#7, ADR-022); split out of PR 28 per the spec's size rule; ADR-027; branch feat/020a-plan-rules-versioning |
| 021 | Food catalog: domain model, bounds/consistency validation, per-100 g normalisation, single-source `buildFoods`, exchange categories + `matchEquivalents`; committed `content/foods/catalog.json` (no nutrient values) | 020 | no | done | split from the original 021 (see spec); licences decided in ADR-015 |
| 021a | Food import scripts: xlsx reader (ADR for the dependency), INSA TCA + Ciqual adapters → validated `SourceTable` JSON; commit the Ciqual 2025 subset for the catalog (Etalab 2.0, attributed); INSA output only to gitignored `.cache/` | 021, 020a | no | done | spec docs/specs/021a-food-import.md; traces/<x → 0 with `censored` flag (loop default; unknown stays null); size fallback moves INSA config to 021b ||
| 021b | INSA TCA in production: Vercel build-time fetch of the official xlsx → validated, server-bundle only (never SPA/precache), fail-closed build; "Eu → Fontes" attribution screen pt-PT (source + version); 44px, 360px, axe | 021a, 002a | no | todo | split from 021; ADR-015; drop the fetch and commit the subset if INSA grants written permission |
| 022a | Plan import storage: `plan_rules_version` table (one draft + one active per person, DB-enforced; create-only migration), storage layer, strict input parser, domain mapping that labels imported targets `dietitian`, plan digest | 013b, 020, 020a | yes | approved | spec docs/specs/022-plan-rules-mcp-import.md (split); notes may hold LF (ADR-027): render via `toDigestLine` or as a separate block, never raw in a digest line |
| 022b | `plan_rules` MCP tool (get, save_draft only) + "importar-plano" prompt (pt-PT, ≤ 1.2k tokens) + plan line in `context` + token-budget samples + MCP contract/privacy tests | 022a | yes | approved | spec docs/specs/022-plan-rules-mcp-import.md (split); notes may hold LF (ADR-027): render via `toDigestLine` or as a separate block, never raw in a digest line |
| 023 | Plan review screen: diff vs active version, activate, structured editor per slot/rule | 022b | no | todo | notes may hold LF (ADR-027): render via `toDigestLine` or as a separate block, never raw in a digest line |
| 024 | Bring the owner's real plan in: owner imports the PDF with "importar plano" in their own claude.ai (draft only), reviews and activates in 023; synthetic rehearsal test + runbook; agents never see the plan | 022b, 023 | yes | approved | spec docs/specs/024-seed-real-plan.md; needs 022/023 live in production (M2 merge) |
| 025 | Supplements domain (pure): spec validation, dose bounds per unit, timing/frequency, `dueOn`, `todayList`, `logDecision`, `matchByName`, `supplementDigest`; source dietitian / other professional / self; never recommends | 020 | no | done | spec docs/specs/025-supplements.md |
| 025i | Supplement review categories: curated, sourced `content/supplements/review-categories.json` (pt-PT names and aliases) + pure matcher + conflict check against the person's intolerances and allergies; neutral warnings in 025g/025h/025e | 025 | no | todo | owner refinement (ADR-039); safety review of the content list |
| 025f | Supplements persistence + API: person-scoped `supplement` + `supplement_log` tables, `/api/me/supplements*`, partner gets identical 404, privacy tests | 025, 012, 011a | yes | approved | designed in 025 spec |
| 025g | Supplements screens pt-PT: Eu → Suplementos (list, editor, "Fora do plano da nutricionista") + Hoje card "Tomei"/"Não tomei" + e2e | 025f, 002a, 011b | no | todo | designed in 025 spec · neutral "confirmar com a nutricionista" note on non-prescribed supplements |
| 025h | MCP `log` tool with `supplement` action (050 adds `meal`), `supplements` count in `context` digest; Claude can't set prescribed or schedule | 025f, 013b | yes | approved | designed in 025 spec |
| 025a | Derived targets: compute per-slot + daily macros from prescribed foods/portions (food composition), with `source` labels | 020, 021a | yes | done | spec docs/specs/025a-derived-targets.md; computed on read (ADR-042); no screenshots needed |
| 025b | Estimated targets domain (pure): BMR equation range (Mifflin-St Jeor, ten Haaf & Weijs, Cunningham), activity bands + session MET energy, protein g/kg, ranges never below BMR, `estimated` label, dietitian-review status | 020, 012 | yes | approved | spec docs/specs/025b-measurements-estimated-targets.md; safety 3b; owner enters values in-app or via own Claude (no seed script, never reads data/) |
| 025b1 | Measurements & estimate profile persistence + API: person-scoped `body_measurement` (dated, one per day) and `estimate_profile` tables, `/api/me/*` routes, partner-isolation tests | 025b, 012 | yes | approved | designed in 025b spec |
| 025b2 | Measurements & estimates screens pt-PT (Eu): enter measurements, see estimated vs plan targets with ranges and method, mark "revisto pela nutricionista" | 025b1, 025a | no | todo | designed in 025b spec |
| 025b3 | MCP: per-person `body` actions (record measurement, read estimates); Claude can never set dietitian-reviewed | 025b1, 013b | yes | approved | designed in 025b spec |
| 025b4 | Import the InBody app CSV export → dated `body_measurement` entries (weight, body fat %, fat mass, skeletal muscle mass, FFM, waist-hip ratio, visceral fat, device BMR as reference); preview before saving, idempotent per date, unknown columns listed, CSV never stored | 025b1, 025b2 | yes | approved | owner request (ADR-038); needs a short spec with a synthetic sample CSV |
| 025c | Plan-fit check domain (pure): energy/protein below estimated floor with hysteresis (21 d ≥10% to show, 14 d <5% to clear), optional skipped-meal signal (051), neutral shareable summary, never flags a plan above the estimate | 025b | yes | approved | owner request 2026-11-30 (ADR-022); safety: proposes, never auto-edits; full dietitian report stays v1.5 |
| 025d | Plan-fit persistence + API + MCP: person-only `plan_fit` table, `GET /api/me/plan-fit`, actions (snooze 28 d, "já falei com a nutricionista", off switch), `pending.planReview` in `context` digest; partner-isolation tests | 025c, 025b1, 022b, 013b | yes | approved | designed in 025c spec |
| 025e | Plan-fit card on Eu (Hoje via 034) + summary screen `/eu/plano/encaixe` + share sheet/copy | 025d, 023 | no | todo | designed in 025c spec · summary lists non-prescribed supplements as neutral questions (removable) |
| 026 | Recipe model (pure domain): validation, plain-text rule, units → grams hooks, allergen derivation from `content/foods/allergens.json`, ingredient → food mapping, `toPlannerRecipe`/`recipePool` (030's `PlannerRecipe`), Bimby variant steps | 021 | no | done | spec docs/specs/026-recipe-model.md; allergen map needs a careful entry-by-entry review (030 hard exclusion depends on it) |
| 026a | Household recipe repertoire persistence + `/api/recipes` (list, get, create, update, archive, restore): one validated jsonb doc per recipe, rev CAS, archive not delete; contract + privacy tests | 026, 012 | no | todo | designed in 026 spec |
| 026b | "Receitas da casa" screens pt-PT (list, detail with Bimby toggle, editor) + e2e | 026a, 002a | no | todo | designed in 026 spec |
| 027 | Recipe bank: ~150 PT-friendly recipes generated + reviewed (sources, steps, Bimby variants), JSON in `content/recipes`, schema-validated | 026a | no | todo | batch in 3 PRs of ~50 |
| 028 | Onboarding flow per `docs/reference-patterns.md`: live sample-week strip, allergies vs preferences, cooking rhythm (batch days, fridge/freezer), taste deck (Pass/Like/Love → repertoire), staples, novelty level, budget rule; repertoire seeded from the owner's dish list | 026, 029c | no | todo | dish list from `data/seed/onboarding.md` (read-only) · intolerances with a tolerance level (e.g. "small amounts OK"), distinct from strict allergies · per-person intolerance config: excluded products list, small-amount tolerance, weekly frequency cap (ADR-035) · per-person onboarding on first sign-in (preferences, breakfasts, dislikes, intolerances, routine). Shared meal preferences can be edited by either member; individual preferences only by their owner; both editable later in Eu. The owner's answers can be pre-filled by the owner via their own Claude (MCP) or an in-app import, never by agents reading data/ (ADR-041) |
| 029 | Household context domain (read side): types, `CONTEXT_BOUNDS`, dates, defaults, `resolveWeek` (attendance precedence, cook/minutes, quick, private `own` section), `diffWeeks`; property tests | 001 | no | done | split from the original 029 (see spec); pure, so not blocked by 012; ADR-015 shared vs private |
| 029a | Household context domain (write side): `validateHouseholdContext`/`validatePersonContext`, `applyHouseholdOps`/`applyPersonOps`, prune, sanitize; property tests (idempotent, commuting ops) | 029 | no | done | split from 029; design decided in spec 029 |
| 029b | Household context persistence + API: `household_context` (shared) + `person_context` (private sick/freeMeal) jsonb docs, CAS on `rev`, `GET`/`POST /api/household/context[/ops]`, `/api/me/context[/ops]`; privacy contract tests | 029a, 012 | yes | approved | split from 029; design decided in spec 029; create-only migration |
| 029c | "Rotina da casa" screen pt-PT (equipment, rhythm, who cooks, attendance pattern, this week, recurring events, holidays, private "Doente"); 44px, 360px, axe; e2e with two contexts | 029b, 012c | no | todo | split from 029; design decided in spec 029 |

## M3 — Weekly planner
| id | title | deps | critical | status | notes |
|---|---|---|---|---|---|
| 030 | Domain planner core: input types/checks, slot needs, recipe-to-slot fit, meal cells from attendance, hard eligibility, `checkWeek` (validates any week/patch, test oracle) | 020, 026, 029 | yes | done | spec docs/specs/030-domain-planner.md; 026 must satisfy `PlannerRecipe` |
| 030a | `generateWeek`: deterministic seeded greedy search, scoring, known ≥70% / maxNew quotas, variety, relaxation ladder that never relaxes safety, explanations | 030 | yes | approved | designed in 030 spec · must keep ADR-035's hard rules (per-person excluded foods, weekly `smallOk` cap; `null` cap = 2/week) via `eligible`/`checkWeek` (ADR-042) |
| 030b | Personal slots per person (breakfast, snacks, pre/post-workout) from that person's plan equivalents + plan count rules (max hard, min as ranking) | 030a, 021 | yes | approved | designed in 030 spec · also plans personal slots for people without a plan, from their own preferences, no targets (ADR-041) · personal slots respect excluded foods and the weekly `smallOk` cap (ADR-035/042) |
| 031 | Per-person servings & personal components for shared meals; compliance per profile | 030, 012b | yes | approved | personal components never use the person's excluded foods and count toward the weekly `smallOk` cap (ADR-035/042) |
| 031b | Usual portion per person: `person.portion_scale` (expand-only, default 1, under portion sharing), endpoint, "Porção habitual" control in Eu | 031, 012b | no | todo | proposed in 031 spec; without it a person with no plan always gets scale 1 |
| 032 | Batch cooking & leftovers (`cooksFor`/`leftoverOf`), lunch boxes from attendance, busy-day quick meals | 030 | no | todo | · per-person "reheated leftovers OK?" preference: leftovers and batch portions go only to people who accept them (e.g. to lunch boxes) · owner pattern: on a lunch-box day, size up the previous dinner and use its leftovers for the lunch box when packable (ADR-035) · **multi-day components** (owner, ADR-044): soups, sides and homemade desserts cooked once in a batch and served across several meals or days (e.g. a pot of soup on Sunday night covers 2–3 days of starters; one dessert batch covers several days), with servings tracked down to zero, respecting fridge days (and freezer where it applies), and counted once in shopping |
| 033 | Semana screen (grid, attendance chips, badges, swap) + "Gerar semana" | 031, 029b | no | todo | · the week starts as a "proposta": both review shared meals, each reviews their own individual meals, then "Aprovar semana". The list is generated after both approve, or when either taps "Fazer lista mesmo assim" (ADR-041) |
| 034 | Hoje screen + Refeição/Receita detail with cook mode | 033 | no | todo | · portions in household terms, not grams; cook by feel (ADR-036) |
| 035 | `plan` MCP tool (get, generate, patch, set_attendance) + prompts "planear semana", "adaptar refeição" | 031, 015, 029b | no | todo | patch returns compliance + grocery diff |
| 035a | `recipes` MCP tool (search, add to repertoire) per docs/mcp-tools.md | 026a, 013b | no | todo | gap found while speccing 026 |
| 036 | Guests per meal | 031 | no | todo | |
| 037 | "Ajustar" sheet on every meal (zero-token): "outra coisa" (3 ranked alternatives that fit the slot, both people's constraints and what's already on the list/bought), swap with another meal (e.g. tonight's dinner ↔ tomorrow's lunch, leftovers follow), move, quick meal, eaten out/delivery; every change shows compliance + grocery diff and is undoable | 032, 040 | no | todo | ADR-009; domain `adjust.*` with property tests |
| 038 | Change suggestions: when context changes (attendance, busy day, guests, later training time) the domain lists affected meals + proposed fixes as cards (aceitar / ignorar); "Pedir ao Claude" hand-off opens Claude with a short prepared prompt for anything free-form | 037, 029b | no | todo | ADR-009; free-form chat stays in the user's Claude via MCP · **leftover-aware adaptation**: when a leftover exists, propose adapting upcoming meals to use it, e.g. swap the next lunch's rice for leftover pasta when both are in the same plan exchange group, or turn it into a lunch box; shown as accept/ignore cards with compliance and grocery diff (ADR-045) |
| 039 | Week-specific training days and times (v1-lite of the athlete module): per day set treino/descanso and an approximate training time; changing it re-flows that person's individual meals (targets via 020 day types, timing around training) and only adjusts time/portions of shared meals; lunch or dinner becomes individual when someone eats out/at work (029 attendance) | 037, 029b | no | todo | owner request 2026-11-30 (ADR-022); full athlete module stays v1.5 · per-person "avoid before training" food groups with a time window (e.g. a food group that causes discomfort within N h of a session), and no-meal-before-training mornings |

## M4 — Shopping
| id | title | deps | critical | status | notes |
|---|---|---|---|---|---|
| 040 | Domain: grocery aggregation (units, conversions, pack rounding), aisles, staples exclusion | 030 | no | todo | property tests; buy in real pack sizes (600 g needed → 1 × 1 kg pack), leftover goes to pantry (045) — ADR-022 |
| 041 | Product catalog incl. non-food, quick-add with autocomplete, recurring items | 040 | no | todo | · quick-add catalog incl. household items, sorted by how often the household buys each (ADR-041) |
| 042 | Compras screen: by aisle, origin badges, live check-off (polling), offline queue | 041 | no | todo | ADR-007 · multi-select "já temos em casa" and delete; very fast add (ADR-041) |
| 043 | `shopping` MCP tool (get, add, regenerate, estimate stub) + prompt "lista de compras" | 042 | no | todo | |
| 044 | Partner's view audit: everything shared works with no diet content | 042 | no | todo | e2e as partner · audit with sharing off, on and mixed (incl. measurements trend) per ADR-033 |
| 045 | Pantry lite ("Já temos em casa"): mark staples/items we have and roughly how much; list generation subtracts them; quick toggle from the list; `shopping` MCP actions so either Claude can record what's at home from a photo or a sentence, and ask clarifying questions while building the list | 042, 043 | no | todo | owner request 2026-11-30 (ADR-020); predictions/auto-depletion stay in v1.5 · leftovers from 050 also count as "já temos em casa" (ADR-045) |
| 046 | Household activity log ("Atividade"): who changed what in shared data (list items added/removed/checked, meal swaps, attendance), shown on the item ("removido pela Ana há 2 h") and as a feed; shared data only, never diet data | 042 | no | todo | owner request 2026-11-30 (ADR-020); privacy via `scopedDb` + `visibleFacets` · diet categories only if shared (ADR-033) |
| 047 | Seasonal suggestions: PT seasonal produce calendar (content, sourced) → gentle "Porque não experimentar melancia esta semana?" in Compras and the planner (novelty within quotas) | 041, 030a | no | todo | owner request (ADR-041) |

## M5 — Logging & learning
| id | title | deps | critical | status | notes |
|---|---|---|---|---|---|
| 050 | Meal logging (one-tap + swap/skip/eaten-out) + `log` MCP tool | 034 | no | todo | · default one-tap "comi mais ou menos o planeado"; optional menos/igual/mais (ADR-036) · **"Sobrou alguma coisa?"** after logging a cooked meal: one tap (nada / um pouco / uma porção / mais), optionally which component, saved as a leftover with fridge days (ADR-045) · **voice logging** (ADR-046): designed for the Claude mobile app's voice mode — the `log` MCP tool accepts one call describing a whole meal (as planned / swapped / skipped / eaten out, plus leftovers) so a spoken sentence becomes one structured log; Claude can confirm or ask about using leftovers. In the app: an optional "nota da refeição" field that works with iOS keyboard dictation (no in-app AI parsing, no API cost) |
| 051 | Habit stats + anchors feeding the planner | 050 | yes | todo | |
| 052 | Weekly retro + rating of shared meals ("gostei / não repetir") | 050 | no | todo | |
| 053 | Web push + prep reminders (descongelar, marmita) with quiet hours | 032 | no | todo | iOS requires installed PWA |

## M6 — Prices & receipts → v1
| id | title | deps | critical | status | notes |
|---|---|---|---|---|---|
| 060 | Stores, StoreProduct, PricePoint (source, date, confidence), promotions | 041 | no | todo | |
| 061 | Domain: basket estimate per store, cheapest + split suggestion, pack-size rounding, confidence | 060 | no | todo | property tests |
| 062 | Receipts: digital PDF parse → on-device OCR (Tesseract.js) → PT receipt parser; Claude fallback via `prices.record_receipt` | 060 | no | todo | research the receipt formats of Mercadona/Continente/Lidl |
| 063 | `prices` MCP tool + "atualizar preços" prompt (rationed web lookup of stale items) | 061 | no | todo | |
| 064 | Store totals + split UI in Compras, weekly budget bar | 061 | no | todo | |
| 065 | "Uso do Claude" card + tips | 015 | no | todo | |
| 066 | v1 hardening: acceptance scenarios e2e, export/delete data, backups job, perf pass | all M1–M6 | yes | todo | then "v1 ready to test" issue |

## Later (not in the loop until v1 ships)
- **v1.5**:
  - athlete module (schedule, overrides, Apple Watch via iOS Shortcut, fuel, adequacy, measurements); changing a training time feeds 038's change suggestions (move pre/post fuel, shift dinner, swap a heavy lunch)
  - dietitian report
  - pantry predictions (auto-depletion, restock suggestions) on top of 045
  - daily tip/quiz/game content bank
  - R2 storage
- **Household members (owner notes, ADR-031)**:
  - optional avatar/picture per person, visible to the other member
  - the household manager (owner) can remove the other member (decide the data rules first: what happens to the removed person's private data and shared history)
- **Plan files and in-app import (owner, ADR-037)**: once private storage exists (R2, v1.5), store each person's plan PDF and photos with version history, newest used by default, replaceable. Allow importing or updating a new plan version directly in the app (upload → draft → review → activate), not only through Claude.
- **AI starter plan for people without a dietitian plan (owner, ADR-037, needs its own critical spec and safety review)**: e.g. the partner asks her Claude for direction. Rules: clearly labelled "gerado por IA, não revisto por um profissional, não é aconselhamento médico"; conservative guardrails (no deficits, standard healthy-eating ranges, respects intolerances); stored as `estimated` and never as `dietitian`; prominent suggestion to see a dietitian.
- **v3+ "Desempenho" insights (owner vision, 2026-11-30; builds on the v1.5 athlete module)**: an opt-in area, separate from the everyday screens, for tracking performance (e.g. snatch / clean & jerk weights, WOD results, running) next to measurements and intake.
  - Surfaces patterns between eating and performance (e.g. pre-workout carbs and session energy) as **hypotheses to try**, with confidence and sample size shown, never as causal claims.
  - Suggestions stay within the dietitian plan. Plan changes go through the dietitian (same path as 025c).
  - Training tips may come later still, framed as general information, not coaching or medical advice.
- **v2**:
  - partner profile and two-profile optimisation
  - snap & decide (plate, barcode, menu helper)
  - recipe import
  - optional in-app API
  - store price fetchers
