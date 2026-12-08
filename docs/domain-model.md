# Domain model

Entities marked (v1.5) or (v2) are planned in the schema now but not built yet.

- **Household** 1—2 **Person** (role owner|partner, dislikes, allergies, portion size, visibility prefs)
- **Person** 0..1 **NutritionProfile** (goals, active PlanRules version, AthleteProfile?) — the partner's is empty until she opts in
- **PlanRules** (versioned per profile)
  - fields: `effectiveFrom`, source (pdf|images|manual|claude), notes, tolerance
  - **Slot** (pequeno-almoço, meio-manhã, almoço, lanche, jantar, ceia, pré/pós-treino): exchange targets per group
  - **Targets** (per slot + daily: kcal, protein, carbs, fat, fibre) each with `source: dietitian|derived|estimated`, `reviewStatus: pending|confirmed-by-dietitian`, method notes. **DailyTargets** may differ for training vs rest days, **Rule** (e.g. "peixe ≥ 3×/semana", "≥ 2 peças de fruta", "sem fritos"), **ExchangeGroup** → equivalents (food + grams)
- **Supplement** (name, dose, timing, prescribed)
- **Food** (a catalog entry in `content/foods/catalog.json`: id, pt-PT name and aliases, exchange category, density, source codes, optional per-source `refNotes` (`exact`|`approx` proxy marker); unqualified meat/fish means raw weight; no nutrient values in the catalog. Built foods take all per-100 g nutrients from a single source, `insa-tca` > `ciqual` > `usda-fdc`, and carry `source {source, version, code}`. A **SourceTable** (per source) may be an **ImportedSourceTable**: rows keep the source `name`, `censored` flags (trace or `<x`, value 0) and `fromMlDensity`, plus per-key source `columns` and the raw file's sha256 (ADR-032; ADR-015) · **Product** (any shop item incl. non-food, barcode, aisle, default pack)
- **Recipe** (ingredients→Food+qty, servings, steps (+ Bimby variant), time, effort, equipment, tags, source repertoire|bank|claude|imported, exchanges/serving; pure model in `packages/domain/src/recipes/`, allergens derived from `content/foods/allergens.json`, see ADR-028)
- **HouseholdContext**: Attendance(day, meal, person → home|out|lunchbox, guests), BusyDay, CookingCapacity(day → who, minutes), Equipment, Mode(holiday|sick|free-meal), RecurringEvent
- **WeekPlan** → **PlannedMeal** (date, slot, shared|personal, recipe, `cooksFor[]`, `leftoverOf`, guests, notes, badges) → **MealServing** (person, portion scale, components[]) → Compliance (per person with rules)
- **MealLog** (person, plannedMealId?, status as-planned|swapped|skipped|eaten-out, what, source app|claude|photo, estimated nutrition + confidence)
- **HabitStats** (per person × recipe/food: frequency, recency, rating, compliance contribution) → **Anchor**
- **GroceryList** → **GroceryItem** (product, qty+unit, origin meal|manual|recurring|predicted, aisle, store, checked_by/at) · **RecurringItem** (product, cadence, learned?) · **Staple**
- **Store** · **StoreProduct** (store, product, pack size, unit) · **PricePoint** (storeProduct, price, date, source receipt|web|flyer|manual|fetcher, promo, confidence) · **Promotion** · **WeeklyBudget**
- **Receipt** (store, date, total, lines → StoreProduct, parse method pdf|ocr|claude)
- (v1.5) **TrainingSession**, **TrainingSchedule** (+ overrides), **BodyMeasurement**, **PantryItem**, **PurchaseHistory**, **ContentItem** (tip|quiz|game), **DietitianReport**
- **McpUsage** (person, tool, action, payload bytes, est. tokens, at)

Privacy: every person-owned table carries `personId`, and all access goes through `scopedDb(session.personId)`. Shared tables (WeekPlan, PlannedMeal, GroceryList, Recipe, prices) carry `householdId`.

## Database tables and scope registry (ADR-023)

`apps/app/server/db/schema.ts` holds the tables; `server/db/scope.ts` classifies each one in `TABLE_SCOPE` and a test fails if a table is missing or misclassified.

| table | scope | key columns |
|---|---|---|
| `household` | root | `name` (≤ 80, nullable) |
| `person` | household | `household_id` → household (RESTRICT), `role` owner\|partner, `display_name` (1–60 after trim); unique `(household_id, role)`, so ≤ 2 people; `user_id` → auth_user (RESTRICT, nullable, unique `person_user_id_key`, 011a): the identity link, so a user has at most one person and one household. Never projected except through `readMe`. Sharing prefs (012b, ADR-055): `share_personal_meals`, `share_portions` (boolean, default true), `share_plan`, `share_goals`, `share_logs`, `share_supplements`, `share_training` (boolean, default false), `share_measurements` (text off\|trend\|full, default off, no CHECK, read fail-closed) |
| `household_invite` | household | 012a, ADR-054: `household_id` → household (CASCADE), `created_by_person_id` → person (CASCADE), `email` (≤ 254, `= lower(btrim(email))`), `token_hash` (unique, 64 lowercase hex; the token itself is never stored), `expires_at`, `accepted_at` / `accepted_by_person_id` → person (SET NULL), `revoked_at`; never both accepted and revoked; partial unique `household_invite_one_open_key` on `household_id` where not accepted and not revoked, so ≤ 1 open invite per household. In `SHARED_EXCLUDED`: touched only by `server/db/invites.ts` |
| `nutrition_profile` | person | `person_id` → person (CASCADE), unique, so 0..1 per person |
| `household_context` | household | `household_id` → household (CASCADE), unique, so 0..1 per household; `doc` jsonb (CHECK object), `rev` integer ≥ 0 (029b) |
| `person_context` | person | `person_id` → person (CASCADE), unique, so 0..1 per person; `doc` jsonb (CHECK object), `rev` integer ≥ 0 (029b) |
| `plan_rules_version` | person | 022, ADR-074: `person_id` → person (CASCADE), `version` int ≥ 1, `status` draft\|active\|superseded, `based_on` int (nullable), `source` pdf\|images\|manual\|claude, `effective_from` date, `activated_at` timestamptz, `content` jsonb (020's `PlanRulesContent`, `validatePlanRules`-clean before every write); unique `(person_id, version)`; partial unique indexes on `person_id` where `status = 'draft'` and where `status = 'active'` (≤ 1 open draft and ≤ 1 active per person); CHECK active ⇒ `activated_at` and `effective_from` set, draft ⇒ `activated_at` null. Peer spec `self` (drafts and targets live in one jsonb column, so no column facet can split `plan` from `goals`). Written only by `server/plan-rules/store.ts` (new draft or draft overwrite); the first save creates the person's `nutrition_profile` |
| `deploy_target` | system | `host_sha256` PK (64 lowercase hex), `vercel_env` production\|preview; the deploy guard (010a): one DB host belongs to one Vercel environment. No plaintext host, no person or household data |
| `auth_user` | system | Better Auth identity (011, ADR-040): `email` text NOT NULL with a unique constraint, `name` text NOT NULL. Lowercasing the email and the 1–60 name length are enforced by the app (Better Auth hooks, spec 011), not by DB CHECK constraints. Read only by Better Auth |
| `auth_session` | user | `user_id` → auth_user (CASCADE, indexed), unique `token`, `expires_at` timestamptz NOT NULL (the 30-day sliding window is Better Auth configuration, not a DB rule) |
| `auth_account` | user | `user_id` → auth_user (CASCADE, indexed), `provider_id` text NOT NULL (`credential` for email+password, app-level), nullable `password` (scrypt hash written by Better Auth); no DB CHECK on either |
| `auth_verification` | system | unused until email flows; `identifier` indexed |
| `auth_rate_limit` | system | per-IP counters (unique `key`, `count`, `last_request` epoch ms bigint) |
| `auth_jwks` | system | 013, ADR-061: signing keys for MCP access tokens; `private_key` encrypted with `BETTER_AUTH_SECRET` |
| `oauth_client` | system | OAuth clients: CIMD (`client_id` = metadata URL) or DCR (random id, capped at 50); nullable `user_id` unused (no user-owned clients) |
| `oauth_resource` | system | the one protected resource `<baseURL>/mcp` and its allowed scopes, seeded at boot |
| `oauth_client_resource` | system | client ↔ resource links (`client_id` → oauth_client, `resource_id` → oauth_resource, CASCADE) |
| `oauth_client_assertion` | system | `private_key_jwt` replay ids; unused (public clients only) |
| `oauth_access_token` | system | opaque access tokens; unused (MCP tokens are JWTs); nullable `user_id` |
| `oauth_consent` | user | per-user consent to a client: `user_id` → auth_user (CASCADE, NOT NULL), `client_id` → oauth_client, `scopes`, `resources`, `created_at` (013b's grant gate) |
| `oauth_refresh_token` | user | `user_id` → auth_user (CASCADE), `client_id`, hashed `token`, `expires_at` (30 days sliding), `revoked`/`rotated_at`; `session_id` → auth_session (SET NULL, so app sign-out keeps the grant) |

- `root`: only `household`, the tenant boundary.
- `household`: `household_id uuid NOT NULL` → household.
- `person`: `person_id uuid NOT NULL` → person `ON DELETE CASCADE`; read only through `scopedDb` (012).
- `user`: `user_id uuid NOT NULL` → auth_user `ON DELETE CASCADE`; one login's auth rows, read only by Better Auth and session code (011).
- `system`: no `person_id` or `household_id`; listed in the commented `SYSTEM_TABLES` allowlist (`deploy_target`, `auth_user`, `auth_verification`, `auth_rate_limit`, `auth_jwks` and the `oauth_*` system tables). No `user_id` either, except the nullable, unused one Better Auth puts on `oauth_client` and `oauth_access_token` (`SYSTEM_TABLES_WITH_OPTIONAL_USER`).

### Claude connections (013c)

`server/db/oauth-grants.ts` (trusted zone) is bound to the session user and reaches routes only as `c.var.grants` (`provideGrants`); it needs a session, not a household. A connection is one `oauth_consent` row: `{ id, client, clientHost, clientName, since }`, where `id` is the consent id, `client` is `claude` / `claudeLocal` only for the pinned Claude CIMD ids and `unverified` otherwise, `clientHost` is the `client_id` URL host (CIMD) or the first redirect URI host (DCR), `clientName` is the client's self-declared name (never a label on its own) and `since` is the consent's `created_at`. Revoking deletes, in one transaction, the consent(s) for that user and client, every refresh and opaque access token of theirs (deleted, not flagged `revoked`, so a replayed old refresh token is unknown rather than reuse that would make Better Auth delete a later reconnect's tokens) and the user's pending authorization codes for that client (`auth_verification` rows, parsed in TypeScript; an unparsable row is skipped), since Better Auth's code grant never reads `oauth_consent`; revoke-all does the same for every client of the user. An `after` hook on `/oauth2/consent` deletes the consenting user's tokens older than their (user, client) consent, so a token that outlived a revoke (an in-flight exchange or rotation) is not revived by a reconnect.

| route | response |
|---|---|
| `GET /api/me/claude` | `{ connections }` of the caller only |
| `DELETE /api/me/claude/:id` | 204; 404 `{ code: "NOT_FOUND" }` for an unknown, malformed, already revoked or other user's id |
| `DELETE /api/me/claude` | 204, always (idempotent) |

All three are behind `requireSession` and `cache-control: no-store`; the DELETEs are behind the origin guard.

## Scoping (012, ADR-051)

Route and MCP code reach data only through `ScopedDb` (`server/db/scoped.ts`); the db import-boundary lint (`eslint/db-boundary.js`) keeps `Db`, tables and drivers out of `server/routes`, `server/http` and `server/mcp`.

- `resolveScope(db, userId)` → branded `Scope { personId, householdId, role }` from `person.user_id`, or null (no household yet → `requireScope` answers `403 no_household`).
- `sdb.own.{select,insert,update,delete}(name, …)` for `PERSON_TABLES` (`person` scope): filtered and forced on `person_id`.
- `sdb.shared.{…}` for `SHARED_TABLES` = `household` scope minus `SHARED_EXCLUDED` (`person`; `household_invite` from 012a): filtered and forced on `household_id`.
- `where` callbacks see only that table's columns and `ops` (`eq ne gt gte lt lte and or not inArray isNull isNotNull like`); the scope filter is ANDed outside them. Values carrying `id`, `personId`, `person_id`, `householdId` or `household_id` throw `ScopeViolation` before any SQL.
- Fixed projections: `sdb.household()` → `{ id, name }`; `sdb.members()` → `[{ id, displayName, role, isSelf, sharing }]`, owner first.
- Fixed writes (012b): `sdb.setSharing(patch)` updates only the caller's own sharing columns and `updated_at`; `sdb.renameHousehold(name)` is owner-only (checked before any SQL) and updates only the scope's household.
- Peer reads (012d): `sdb.peer.select(name, { where?, orderBy?, limit? })` → `{ shared: false } | { shared: true, subjectId, visible, rows }` with rows already projected by the table's `FacetMap` under the prefs read by the same statement (limit default 100, max 500; `where` / `orderBy` columns also need their facet shared, otherwise `{ shared: false }`; default order `id`), and `sdb.peer.trend(name, { series, filter? })` → `{ shared: false } | { shared: true, subjectId, trend }` over a series declared in the table's peer entry (two latest completed Lisbon weeks; value tagged `measurements`; filter: equality on declared `by` discriminators tagged `household` / `measurementsTrend` only; `measurementsTrend` never tags a numeric or date column). The subject is always the scope's single other member (no id argument); each call is one statement gated by the subject's switch for the table's `PEER_CATEGORY` entry (`server/db/scope.ts`, exhaustive over `PERSON_TABLES`; `measurements` rows only at `full`, `trend` at `trend` or `full`; `'self'` answers without SQL). No insert, update or delete. Every current person table (`nutrition_profile`, `person_context`) is `'self'`.
- `sdb.transaction(fn)` keeps the scope on one transaction.
- Pre-scope: `server/db/onboarding.ts` (`createHousehold`, `acceptInvite`), bound per request as `c.var.onboarding`.
- Invites (012a): `sdb.invites.{create,revoke,current}` (owner only, `can(role, 'invite')`) and `onboarding.acceptInvite`. Domain `inviteStatus` (precedence accepted → revoked → expired iff `now >= expiresAt` → open), `INVITE_TTL_MS` (72 h), `HOUSEHOLD_MAX_MEMBERS` (2), `can(role, action)` in `packages/domain/src/household/`.
- `role` (`owner`/`partner`) is household admin only; the creator is `owner`.

## Visibility facets (012b, ADR-033, ADR-055)

`packages/domain/src/household/visibility.ts`: `visibleFacets(viewerId, subjectId, subjectSharing)` decides what one member may see about the other; `projectForViewer(row, facetMap, visible)` applies it through an exhaustive `FacetMap<T>` (hidden keys omitted). The subject sees every facet; another viewer never sees `self`. Shared-meal names, recipes, attendance and grocery quantities are household data and never pass through it.

| facet | switch | covers |
|---|---|---|
| `mealName` | `personalMeals` (default on) | name, recipe and portion of the subject's personal meals |
| `portion` | `portions` (default on) | serving scale and personal components on shared meals |
| `plan` | `plan` | the active plan's structure and per-meal exchanges derived from it |
| `goals` | `goals` | daily targets, their source and review labels, plan-fit energy/protein status |
| `logs` | `logs` | logged meals, compliance, weekly adherence, scores |
| `measurementsTrend` | `measurements` ≥ `trend` | a `Trend` per metric (`trendOf`: direction between two weekly means, 1% dead band, week-level dates) |
| `measurements` | `measurements` = `full` | dated values and the body data behind estimates |
| `supplements` | `supplements` | the supplement list: name, dose, timing, source label |
| `training` | `training` | training days, session times and types, day type |
| `self` | none | everything else: plan drafts and history, sensitivities, private modes, supplement intake, mute state, account data |

## PlanRules (private, per person)

`packages/domain/src/plan-rules/` holds the dietitian's plan as pure data (ADR-026). Plan rules are diet data: private by default and shared with the other member only if its owner switches on that category (ADR-033).

- **Content**: exchange `groups` (slug id, name, equivalents of food + grams), `slots` (kind, `dayTypes` training and/or rest, exchanges of `portions` in 0.25 steps, optional macro targets), `daily` targets for `rest` and optionally `training` (falls back to rest), `rules` (`count` per day/week of a group or tag, or a free `note`), optional `tolerance.pct` and notes. Each target has `min`/`max`, a `source` (dietitian, derived, estimated; an estimate must be a range) and a `reviewStatus`.
- **Validation**: `validatePlanRules` returns `{ ok, errors, warnings }`. Limits come from `PLAN_BOUNDS`; warnings (`lowDailyEnergy`, `macroEnergyMismatch`) never block. Every string must be plain text (`isPlainText` in `src/text.ts`, shared with 029a labels; `badText` otherwise; LF allowed only in `notes`), so `ok: true` content is safe to store as-is and to show inline, except that `notes` are the only multi-line fields: every renderer (digest, MCP brief/full, UI) must collapse LF with `toDigestLine` or render notes as a separate block, never raw inside a one-line digest entry. Issues carry a code, a path and numeric params, never plan text.
- **Tolerance**: `effectiveTolerance` is the plan's `pct` or 0.10. `toleranceBand` widens a target to `[max(0, min·(1−pct)), max·(1+pct)]`; `exchangeBand` does the same for portions. Count-rule minimums are hard floors and are never widened (`countRuleBand`).
- **Day type**: `dailyTargetsFor(content, dayType)` and `slotsFor(content, dayType)` (canonical `SLOT_ORDER`).
- **Versions** (020a, ADR-027): `PlanRulesVersion` carries `personId`, a per-person `version` number, `basedOn` and a status lifecycle `draft → active → superseded`. `saveDraft` only saves drafts (one open draft per person, re-saves overwrite it); `activateDraft` is the only path to `active`, revalidates the draft, supersedes the previous active and returns `changed` in safe write order; `activeVersion` is `null` on zero or several actives. Content and the identity/date fields of non-draft versions never change. Malformed own history fails closed (`corruptHistory`); other people's versions never influence an op, and naming one is `personMismatch`.
- **Import** (022, ADR-037, ADR-074): Claude sends a `PlanDraftInput` (020's content without labels or `foodId`; targets as `{ min, max, estimated? }`, format in `PLAN_DRAFT_SHAPE`). The server parses it strictly (`server/plan-rules/parse.ts`, zod, unknown keys rejected, ≤ 25 `badShape` issues plus `more`), then `fromDraftInput` labels every target: printed values `dietitian`/`confirmedByDietitian` with no method; values marked `estimated: true` (not printed in the plan) `estimated`/`pending` with method `claude-import`. Claude can never produce `derived` targets or a printed label for an estimate. `planRulesDigest` / `renderPlanRulesDigest` summarise the active version and the open draft (counts incl. estimated targets, tolerance, daily macros as `[min, max]`, warning codes; never ids; plan text only in `full`, as JSON strings) and `contextPlanLine` gives `{ active: { version, effectiveFrom }, draft: { version } }`.
- **Derived targets** (025a, ADR-043): `deriveTargets(content, foods)` in `packages/domain/src/derived/` computes per-slot and daily kcal/protein/carbs/fat/fibre for each day type from the prescribed exchange portions and food composition. One portion of a group is a per-macro range over its resolved equivalents (`lo` min, `mid` unweighted mean, `hi` max); totals add `lo`, `mid` and `hi` separately and round once at the output (kcal 5, g 1, half-up) into a `Target` with `source: 'derived'`, `reviewStatus: 'pending'`, `method: 'composition-v1'`. An unresolved prescribed portion makes that macro `null` (unknown, never 0); a slot without exchanges is skipped and marks the daily value `partial`; training days without training slots fall back to rest. It re-validates the plan and referenced foods and fails closed. **Derived targets are computed on read and never stored**: they are a separate read model next to the plan's own targets (`targetsSideBySide`, `effectiveTarget = plan ?? derived`) and never edit PlanRules. They are the person's health data: consumers compute them only from the session person's active plan. The output carries no plan or catalog text, only kinds, indices, paths, codes, numbers and source ids/versions.

## HouseholdContext (shared) and PersonContext (private)

`packages/domain/src/context/` resolves, per date and meal (lunch, dinner), who eats at home, who takes a lunch box, who cooks and with how many minutes (`resolveWeek`), and what changed between two resolutions (`diffWeeks`). See ADR-016.

- **Shared logistics** (`HouseholdContext`, both members read and write): equipment, cooking rhythm, weekly cooking capacity, each member's weekly attendance pattern, one-off attendance, busy days (minutes only), `holiday`/`away` modes and recurring events.
- **Write side**: `validateHouseholdContext`/`validatePersonContext` return every issue (code, path, numeric params, never user text); `applyHouseholdOps`/`applyPersonOps` apply idempotent, commuting set/remove ops atomically and return a canonical document; `pruneContext` and `sanitizeHouseholdContext` keep it tidy. Issue/Result types: ADR-017.
- **Private** (`PersonContext`, own only): `sick` and `freeMeal`. They appear only in `ResolvedWeek.own`, never in `days`, so the shared result cannot depend on them.
- Subjects are named `memberId`, never `personId`. Monday = 0. Attendance precedence: override, away, recurring `out` event, weekly pattern (a pattern lunch box becomes home on holiday).

### Household context: storage and routes (029b, ADR-056)

- **Storage**: one `household_context` row per household (`sdb.shared`) and one `person_context` row per person (`sdb.own`), each a jsonb `doc` plus a `rev` counter. No row means the defaults with `rev: 0`; GET never writes.
- **Load** (pure, `loadHouseholdContext(raw, memberIds, today)` / `loadPersonContext(raw, today)`): validate the stored doc against the membership it was written for (its `pattern` keys), sanitize to the current members, prune entries that ended > 14 days ago. A doc that fails is a 500 (`{ error: "internal" }`, logged as `context_doc_invalid:<codes>`) and is never overwritten. This is where a future `v: 2` doc is upgraded.
- **Write** (`server/context/store.ts`): read → load → `apply*Ops` → compare-and-swap on `rev` (update `where rev = <read rev>`, or insert with `rev: 1`). A lost race (zero rows, or `23505` on insert) re-reads and reapplies the same ops up to `CONTEXT_WRITE_RETRIES = 3` times, then `CONTEXT_CONFLICT`.
- **Today**: `localIsoDate(clock(), 'Europe/Lisbon')`; the default week starts at `weekStart(today)` (Monday).
- **Routes** (all behind `requireSession` + `requireScope`, POSTs behind the origin guard, `cache-control: no-store`, bodies ≤ 64 KiB):

| route | response |
|---|---|
| `GET /api/household/context[?start=YYYY-MM-DD]` | `{ context, rev, week }`; `week = resolveWeek(…, own: caller's private doc)` |
| `POST /api/household/context/ops { ops }` | `{ context, rev }` |
| `GET /api/me/context` | `{ context, rev }` of the caller only |
| `POST /api/me/context/ops { ops }` | `{ context, rev }` |

- **Errors**: 400 `{ code: "CONTEXT_INVALID", issues }` (codes, paths, numeric params; `badShape` at `ops` for a non-object body or missing `ops`; `badDate` at `start`), 409 `{ code: "CONTEXT_CONFLICT" }`, 413 `{ code: "PAYLOAD_TOO_LARGE" }`. Body keys other than `ops` and any query/header ids are ignored. Responses never carry row ids or timestamps.

## Planner (030; ADR-042)

`packages/domain/src/planner/` turns a `PlannerInput` into checks today and into a `WeekPlanDraft` from 030a. The server builds the input from both members' constraints in a dedicated read that is never returned.

- **Input**: `start` (a Monday), 029 `days` (never `own`), household equipment and rhythm, `eaters` (per member: plan rules or `null`, seven day types, sensitivities with level, `avoidTags`, `blocked` recipe ids, `excludedFoodIds`, `smallOkWeeklyCap` or `null` = 2/week, `personalSlots` or `null` = breakfast + afternoon snack for a person without a plan), `recipes` (`PlannerRecipe` from 026's `recipePool`), `categoryOfFood`, `containsOfFood` (026's allergen map for plan equivalents; a missing food contains everything), `seed`, `novelty.maxNew`, `recent`, `affinity`, `fixed`. `validatePlannerInput` is total over `unknown`; limits live in `PLANNER_BOUNDS`.
- **Cells**: `mealCells(days)` yields one `shared` cell (≥ 2 diners) or one `individual` cell per (date, meal), plus one `lunchbox` cell per lunch-box member (20 min, `packable`). Key `${date}:${meal}:${kind}:${memberId|all}`.
- **Buckets and fit**: plan groups merge into buckets by 021 category; `slotNeeds` gives per-bucket portions with 020's band; `recipePortions` measures a recipe serving in the same units; `fitRecipe` picks the best scale in `PORTION_SCALE` that never exceeds a band and reports exact `gaps` below it.
- **Hard constraints**: `eligible(recipe, cell, prepareEaters(input), household)` (internal; memoised per recipe on the prepared eaters). **Validator**: `checkWeek(week, input)` → `{ shared, personal }`, empty iff the shared week is valid. **Write gate**: `checkAll(week, personalByMember, input)` = `checkWeek` plus `checkPersonal` for every eater's stored personal meals (030b, ADR-052), since `max` rules and the `smallOk` cap span both; servers gate every write (shared cells included) on `isWeekValid(checkAll(...))`, never on `checkWeek` alone or a viewer's projection, and return a neutral `othersCell` when only the other member's personal violations block a write (ADR-042). 035 validates the week's shape before calling it.
- **WeekPlanDraft** (030a): `meals: PlannedMeal[]` (key, date, meal, kind, eaters, cook, minutes, `recipeId | null`, `leftoverOf`, `cooksFor`, shared `why` codes, `unfilled`), week-level `relaxed`, `stats`, and `personal[memberId] = { servings, ruleShort, meals }`.
- **Generation** (030a, ADR-049): `generateWeek(input)` → `GenerateResult`: the draft, `invalid` with issues from `validatePlannerInput`, or a server-only `FixedRefusal` (`error: 'fixedViolates'`) when a fixed meal breaks a `checkWeek` rule for its cell. The refusal keeps the audience split: `issues` has `fixedViolates` at `fixed[i]` for shared hits only and `personal[memberId]` has each member's own hits; servers return `fixedRefusalFor(refusal, viewer)` (shared plus the viewer's own paths, else one path-less `othersCell` when only another member blocks it). Fixed meals are kept verbatim (`why: ['fixed']`, or `['leftover']` with `leftoverOf`, the hook for 032); open cells are filled greedily, most constrained first, by a weighted score (`PLANNER_WEIGHTS`) with one seeded jitter draw per (cell, candidate). Quotas and variety limits live in `PLANNER_QUOTAS`. `checkWeek(generateWeek(i).value, i)` is always empty.
- **Serving seam for 031**: one `Serving { key, scale, gaps, fit: within|gaps|noSlot|unverified, why }` per (cell, eater with rules). 031 turns `scale` + `gaps` into portions and components from the plan's own equivalents (see Servings below).
- **Personal slots** (030b, ADR-052): after the shared week, `planPersonal` plans each person's non-lunch/dinner slots (`PERSONAL_SLOTS`) into `personal[memberId].meals: PersonalMeal[]` (key `${date}:${slot}:${memberId}`, `recipeId | null`, `scale`, `items` = one plan equivalent per exchange as `{ groupId, equivalent, foodId | null, portions, grams }`, exact `gaps`, `fit` or `null` without a plan, private `why`, `unfilled`). With a plan: the plan's slots for that day type, from a known quick recipe tagged `breakfast`/`snack` that fits (AC4) or the slot's own equivalents. Without a plan: the person's own slots from known tagged recipes at the usual portion, no targets. Hard: sensitivities, blocked recipes, excluded foods (unknown foods fail closed), count-rule `max` for tags and groups (counted with the lunches and dinners they eat; a shared meal counts the plan's prescribed group portions for that slot), the weekly `smallOk` cap and the plan's maximums. `min` rules rank and, when unmet, go to `ruleShort`. `checkPersonal(week, meals, memberId, input)` judges one person's personal meals (personal codes only, incl. `badSlot`/`badItem`; also the planner's time and equipment limits, and a patch's scale against the recipe's fit); writes gate on `checkAll`.
- **Privacy**: shared outputs (`meals`, `why`, shared violations) never carry a sensitivity, a diet reason or anything else derived from one member's private data, except `notForEveryone`, which only appears on `shared` (all-eaters) cells. Cell keys of individual and lunch-box cells end in a member id (attendance is shared household data, 029), so a hit on such a cell is reported only under `personal[memberId]`. Everything about one member's diet or health is under `personal[memberId]`, which servers return only to that member (or to the other member if the subject shares that category, ADR-033). A member edits shared cells and their own single-eater cells only (ADR-042).

## Servings (031; ADR-058)

`packages/domain/src/servings/` turns each `PlannedMeal` with a recipe into one **MealServing** per eater, split by audience:

- **EaterProfile**: `plan` (`rules`, `dayType` = `'rest'` until 039, `avoid` food ids, 030's `Serving`) or `noPlan` (`pref.scale` on `PORTION_SCALE ∩ [0.5, 2]`, `DEFAULT_PORTION_PREF` = 1, persisted by 031b in `person.portion_scale`, read only through `toPortionPref`, written only through `parsePortionPref`). `validateEaterProfile` → `outOfBounds | badStep | notFinite | keyMismatch`. `componentAvoid(rules, eater, containsOfFood)` builds `avoid` from excluded foods, foods hitting any of the person's sensitivities (any level, so a component never adds a `smallOk` dish) and foods with no allergen entry (fail closed).
- **`servingsForMeal(meal, recipe, profiles, categoryOfFood)`**: `[]` without a recipe; else one `{ household, private }` per eater in `meal.eaters` order (`missingProfile`, `invalidProfile`, `invalidRecipe`, `recipeMismatch`, `tooManyEaters` > 12, `duplicateEater`). The recipe is re-checked against 030's `PLANNER_BOUNDS` (`invalidRecipe`). `invalidProfile` carries the failing `memberId` and is server-only: project it with `servingsErrorFor(error, viewer)`, which keeps the issues for the subject and gives anyone else one path-less `othersProfile`. `unverified` is recomputed from the recipe and rules (030's predicate), not only taken from `serving.fit`; a non-finite served amount is never `within`. `meal` is never changed. A plan eater keeps 030's scale; 031 reuses 030's `planBuckets`/`recipePortions`/`slotNeeds` and adds **personal components** (`fillGaps`): for each bucket below `band.lo` (≤ 3, largest gap first), the first usable equivalent of the bucket's groups in plan order, preferring a food already in the recipe; grams aim at the need, are kitchen-rounded and stepped up until the bucket reaches `band.lo` (never more than one kitchen step above `band.hi`). Only catalog foods are usable (an unknown plan `foodId` is skipped, so private plan text never reaches the household). No usable equivalent → no component, compliance shows `below`. A no-plan eater gets `pref.scale`, no components and `private: null`, and no diet code runs for them.
- **HouseholdServing** `{ mealKey, memberId, scale, components: { foodId, qty, unit }[] }`: the only part a server stores (`meal_serving`, 033/035). `servingFacetMap(kind)`: `mealKey`/`memberId` household; `scale`/`components` are `portion` on shared meals and `mealName` on individual meals and lunch boxes.
- **PrivateServing** `{ memberId, dayType, portions, componentBuckets, compliance, complianceBuckets }`: diet data, computed on read in the subject's own scope, never stored. `privateServingFacetMap`: `dayType` → `training`, `portions`/`componentBuckets`/`complianceBuckets` (per-bucket need, served and status: plan structure) → `plan`, `compliance` (the meal's plan-fit status only) → `goals` (ADR-034).
- **Compliance**: `mealCompliance(needs, served, { unverified, slack })` → `within | outside | noSlot | unverified` with per-bucket `below | within | above` (a component's one-step rounding allowance is not `above`). `dayCompliance(meals, freeMeals)` → counts `{ within, outside, freeMeal, notApplicable }`; a meal in `ResolvedWeek.own.freeMeals` is never scored. Private modes are never inputs of a household serving.
- **Kitchen rounding** (ADR-036, rough guidance): `kitchenRound(q, unit, 'serving' | 'cook')`: g/ml in steps of 1/5/10/25 (below 50/250/1000/above), half up, never 0 for a positive amount; units to the nearest half per person, rounded up for cook totals.
- **Cook and grocery**: `cookQuantities(recipe, servings)` = `{ servings: Σ scale, ingredients: { key, foodId?, unit, raw, qty }[], components: grouped by (food, unit) }` ("q.b." stays `null`); `servingIngredients(recipe, scale)` gives one person's rounded amounts; `groceryLines` gives raw amounts with no member id, so 040 sums the week before rounding to packs.
