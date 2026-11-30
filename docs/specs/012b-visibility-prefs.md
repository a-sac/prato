---
id: 012b
slug: visibility-prefs
milestone: M1
critical: true         # privacy boundary between household members (what one member sees of the other); migration on `person`
deps: [012]
blocked_on: ""
---

# 012b — Visibility prefs, `visibleFacets` and household rename

## Goal
Some household rows are about one person: a personal meal, that person's portion of a shared meal, the grocery origin badge "for A's lunch". Scoping (012) lets both members read these rows. This item decides, in one pure function, which facets of such a row the other member may see. The owner settled it in ADR-020: sharing is the default and hiding is the option. Meal names and portions are shared unless the subject switches them off, and diet details are never shared. The item adds the two per-person switches, the endpoint that changes them and the owner-only household rename. It also fixes the contract that 030/031/033/040/042/046 must follow and that 044 audits. The design is settled in spec 012 ("Decided for 012b") and ADR-020. Screens are 012c.

## Acceptance criteria
Assumptions: 011a supplies `requireSession`, the same-origin guard for mutating `/api/*` and the `{ code }` error style. 012 supplies `requireScope`, `c.var.sdb`, `members()`/`household()` and the household-name rules from its AC8. If the names differ, keep the behaviour.

- [ ] AC1 Facets (pure). `packages/domain/src/household/visibility.ts` exports these:
  - `FACETS = ['mealName', 'portion', 'diet'] as const` and `Facet`.
  - `SharingPrefs { personalMeals: boolean; portions: boolean }` and `DEFAULT_SHARING = { personalMeals: true, portions: true }`.
  - `visibleFacets(viewerId, subjectId, sharing): readonly Facet[]`, in `FACETS` order:
    - When `viewerId === subjectId`, all three facets.
    - Otherwise `mealName` if and only if `sharing.personalMeals`, and `portion` if and only if `sharing.portions`. `diet` is **never** included.
  - Facet meanings:
    - `mealName` covers the name, recipe and portion of the subject's **personal** meals.
    - `portion` covers the subject's serving scale and personal components on **shared** meals.
    - `diet` covers exchanges, macros, targets, compliance, scores, logs, measurements, supplements, athlete data, plan rules and diet badges such as "refeição livre".
  - Shared-meal names, recipes, attendance and grocery quantities are household data. They are always visible and never pass through `visibleFacets`.
- [ ] AC2 Projection (pure). `projectForViewer(row, facetMap, visible)` returns a shallow copy of `row` holding only keys whose facet is `'household'` or is in `visible`. Hidden keys are **omitted**, not nulled. The input is never mutated.
  - `facetMap: FacetMap<T> = { readonly [K in keyof T]-?: Facet | 'household' }`. Typing it this way means a new field on a consumer's row type fails typecheck until it is classified.
- [ ] AC3 Patch parsing (pure). `parseSharingPatch(input: unknown): Result<Partial<SharingPrefs>, 'INVALID_SHARING'>` never throws for any JSON value.
  - Known keys are `personalMeals` and `portions`, and each must be a boolean when present.
  - Unknown keys (for example `personId` or `diet`) are dropped, following 012 AC2.
  - Errors: a non-object input, a known key with a non-boolean value, or no known key at all.
- [ ] AC4 Migration. One generated migration (`pnpm db:generate --name sharing_prefs`) adds `person.share_personal_meals boolean NOT NULL DEFAULT true` and `person.share_portions boolean NOT NULL DEFAULT true`. Nothing else changes.
  - `check-migrations` reports zero issues, since an `ALTER TABLE … ADD COLUMN` with a default is expand-only.
  - Given person rows created under the previous migration, When this one applies, Then they read `true`/`true`, per ADR-020.
- [ ] AC5 Members read. `sdb.members()` adds `sharing: { personalMeals, portions }` to each item. The exact key set becomes `{ id, displayName, role, isSelf, sharing }`.
  - `GET /api/household` returns it for both members, so each member sees what the other shares.
  - It still never returns `userId`, an email or a timestamp.
- [ ] AC6 `PATCH /api/me/sharing` runs behind `requireScope`. Its body is parsed by AC3.
  - A valid body returns 200 `{ sharing: { personalMeals, portions } }`, the caller's full prefs after the write.
  - An invalid body returns 400 `{ code: "INVALID_SHARING" }` and writes nothing.
  - The write is `sdb.setSharing(patch)`, which updates only `person WHERE id = scope.personId`, and only the given columns plus `updated_at`.
  - A user with no person gets 403 `{ error: "no_household" }`. A cross-origin request gets 403 from 011a's guard.
- [ ] AC7 `PATCH /api/household` runs behind `requireScope`. Its body is `{ name: string | null }`.
  - Checks run in this order:
    1. A caller who is not the owner (`can(role, 'renameHousehold')` is false) gets 403 `{ code: "FORBIDDEN_ROLE" }`, whatever the body. No DB read or write happens.
    2. A missing `name` key, a non-string non-null value, or more than 80 characters after trim gives 400 `{ code: "INVALID_HOUSEHOLD_NAME" }`.
    3. Blank becomes `null`.
  - On success it returns 200 `{ household: { id, name } }`.
  - The write is `sdb.renameHousehold(name)`, which updates only `household WHERE id = scope.householdId`. It re-checks the role in the trusted zone and returns `{ ok: false, code: 'FORBIDDEN_ROLE' }` without SQL for a partner. This is defence in depth for 013/MCP callers.
- [ ] AC8 Headers. Both PATCH responses have `cache-control: no-store`. Errors follow 012 AC10: 500 `{ error: "internal" }`, and the log holds no values.
- [ ] Privacy:
  - P8 and P9 below are green.
  - Using the `seedHouseholds` fixture (H1: A owner, B partner; H2: C owner), a DB snapshot diff after every PATCH shows only the caller's own `person` row changed (sharing), or only the caller's own `household` row changed (rename by the owner).
  - B's rename attempt changes nothing.
  - A body or query `personId`, or an `x-person-id` header naming A or C, gives a response byte-identical to the same request without it, and changes only B's row.
  - No response contains another household's ids or names.
- [ ] pt-PT copy / a11y: N/A. There is no UI and no catalog string; 012c maps `INVALID_SHARING`, `FORBIDDEN_ROLE` and `INVALID_HOUSEHOLD_NAME` to copy.
- [ ] Token budget (if MCP): N/A. No tool changes. MCP tools added later (035, 043) return the same projected rows as the app (Consumer contract), so they inherit the facet rules.

## Design
- **Domain (pure)**: `packages/domain/src/household/visibility.ts` (AC1–AC3), `household/index.ts`, and a re-export from `src/index.ts`.
  - `can(role, action)` gains the action `'renameHousehold'`, allowed for the owner only. If 012a has merged, extend its `household/roles.ts`. If not, create `roles.ts` with `can` and this single action, and 012a extends it.
  - Ids are plain `string`, matching how 029 names `memberId`.
- **DB**:
  - `schema.ts` `person` gains `sharePersonalMeals: boolean('share_personal_meals').notNull().default(true)` and `sharePortions: boolean('share_portions').notNull().default(true)`. The migration is generated (AC4).
  - These are sharing settings, not health data, so they stay on `person` (household scope, `SHARED_EXCLUDED`). `TABLE_SCOPE` does not change.
- **`server/db/scoped.ts`**: the `members()` projection gains `sharing`. It adds `setSharing(patch): Promise<SharingPrefs>` and `renameHousehold(name): Promise<Result<{ id, name }, 'FORBIDDEN_ROLE'>>`. These are fixed projections on `person` and `household`; neither table becomes reachable any other way.
- **Routes**:
  - `PATCH /api/household` goes in `server/routes/household.ts` and reuses 012's name normalizer. If that normalizer is route-local, export it from the same module and do not duplicate it.
  - `PATCH /api/me/sharing` goes next to 011a's `/api/me` route.
- **UI**: none (012c renders the switches under "O que a outra pessoa vê").
- **Files** (about 350 lines):
  - `packages/domain/src/household/{visibility,visibility.property.test,index}.ts` (plus `roles.ts` if absent) and `src/index.ts`.
  - `apps/app/server/db/{schema,scoped}.ts`, `server/db/migrations/**` (generated), `server/routes/household.ts`, the `/api/me` route file, and `server/db/scoped.property.test.ts` (P5 key set, P8, P9).
  - `server/routes/{household-rename,sharing}.contract.test.ts`.
  - Docs: `decisions.md` (Proposed ADR below), `domain-model.md` (person columns, the Facet table), `backlog.md`, `progress.md`.

### Consumer contract (binding on later specs; 044 audits it)
Whenever a household-scoped row or response is *about one person* (it has a subject), the server builds the response with `projectForViewer(row, MAP, visibleFacets(viewer, subject, sharingOf(subject)))`. `sharingOf` comes from `sdb.members()` in the same request and is never cached across requests. Diet data is never stored in household rows at all: it stays in person tables behind `sdb.own`, and `diet` in a `FacetMap` exists only for responses that merge the viewer's own data.
- **030 planner**: its output keeps household-visible fields (slot, shared or personal, `subjectId` for personal meals, recipe, per-person scale) apart from diet-derived output (compliance, exchanges, macros), which is per person only. No diet value may be encoded into a name, a note or a badge.
- **031 servings**: the per-person scale and personal components on a shared meal are `portion`, and a personal meal is `mealName`. Compliance is `diet` and is stored person-scoped. 031 records whether `MealServing` is person- or household-scoped, and why.
- **033 Semana**: it renders only projected data. When the other member's personal meal is hidden, the slot shows as "personal" with no name, recipe or portion (the copy is 033's). The other member's compliance and badges never appear.
- **040 grocery domain**: an origin is `{ plannedMealId, subjectId | null }`. Quantities and items are household data and are always listed, as ADR-020 requires the list to cover both members' meals.
- **042 Compras**: an origin badge for another member's personal meal shows the meal name only with `mealName`. Otherwise the badge is neutral.
- **046 Atividade**: the actor's display name is shared. An entry about a personal meal is projected with the subject's `mealName`. Diet events are never logged in the feed.
- **044 audit**: e2e as the partner with both switches on, then both off. A server test walks every household-row response for both viewers and asserts that no `diet`-tagged key and no hidden facet appears.

### Proposed ADR (the implementer files it under the next free number)
**Visibility facets for household rows about a person.** Decision: three facets: `mealName` and `portion`, which the subject controls through `person.share_personal_meals` and `person.share_portions` (both default `true`, ADR-020), and `diet`, which is never cross-person. A pure `visibleFacets` plus an exhaustive `FacetMap` projection is the single place that decides this, and every consumer must use it (contract above, audited by 044). Hidden keys are omitted rather than nulled. Why: one testable rule instead of per-screen conditionals, with typecheck forcing every new field to be classified. Alternatives: prefs in a person-scoped table (rejected: the other member must read them to project, and they are not health data); per-field prefs (rejected: no need, more UI).

## Test plan
- **Property tests** (domain, fast-check, seeded, ≥ 200 runs; ids drawn from a pool of 3, so viewer = subject occurs often):
  - V1: for every `viewer ≠ subject` and any prefs, `'diet' ∉ visibleFacets(...)`.
  - V2: for `viewer = subject`, the result equals `FACETS`.
  - V3: for `viewer ≠ subject`, `mealName ∈ r` if and only if `personalMeals`, `portion ∈ r` if and only if `portions`, and `r` is a sublist of `FACETS`.
  - V4: for a random row, `FacetMap` and viewer/subject, the output keys are exactly the visible or `'household'` keys, the values are `===` the input's, no `diet` key appears when `viewer ≠ subject`, and the input is unchanged (deep-frozen).
  - V5: `parseSharingPatch` never throws on `fc.jsonValue()`. On `ok`, the value has only known boolean keys, at least one. On a known key with a non-boolean value, it gives `INVALID_SHARING`.
- **Scoped property tests** (pglite, ≥ 100 runs):
  - P5 is updated to the new exact key set.
  - P8: for any actor X and patch, `setSharing` changes only X's `person` row and only its sharing columns and `updated_at`. Every other person and household is deep-equal before and after.
  - P9: for any actor and name, `renameHousehold` writes nothing when X is a partner, and when X is the owner it writes only X's household.
- **Contract tests** (pglite through `app.request()`): AC5–AC8 and the Privacy ACs, including the snapshot diffs, the forged-id variants and the cross-origin 403.
  - Migration test: 010's upgrade-path test, extended with persons inserted before `sharing_prefs` that read `true`/`true` after it.
- **E2E**: none (012c).

## Out of scope
Screens and copy (012c). Per-field or per-meal sharing. Sharing any diet facet. Display-name edits. Ownership transfer. Projection code inside the consumers themselves (each item owns its projection under the contract above).

## Risks / notes
- **Parallel migrations**: 011a, 012a and 012b each generate a migration. Whichever merges later rebases, deletes its own unmerged migration and regenerates it, because the append-only check rejects `outOfOrder` entries. Merged migrations are never edited.
- **Inference**: even when the meal name is hidden, a personal meal's ingredients still reach the shared list. This is accepted, because the list must cover both members (ADR-020) and meals are not secret. The switch hides labels; it does not hide that a meal or its groceries exist.
- **Stale clients**: if a switch is turned off, a copy the other member has already fetched may persist until the next refetch. Responses are `no-store`, so the next request applies the new prefs.
- **Owner steps**: approve this critical spec. There is no env change and no secret.
