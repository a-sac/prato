---
id: 031b
slug: usual-portion
milestone: M3
critical: false        # additive expand-only column (no data altered or dropped); own-row read/write only, no new cross-member read path (the value reaches the other member only later, through 033's already-critical serving projection); no nutrition maths (applies only to people without a plan, ADR-018/058); range and steps already owner-approved (ADR-036)
deps: [031, 012b]
blocked_on: ""
---

# 031b — Usual portion per person ("Porção habitual")

## Goal
031 serves a person without a plan at `pref.scale` (ADR-058), but nothing stores that preference, so 033's service passes `DEFAULT_PORTION_PREF` (1) for everyone without a plan. Someone who usually eats more or less than one dose of a recipe then gets wrong cooking quantities and a wrong shopping list. This item stores each person's usual portion on their own `person` row, adds a small own-row API, and adds a "Porção habitual" control in Eu. It all works in the app with zero Claude usage. The range and steps are already decided: 0,5–2 in quarter steps, default 1 (ADR-036), i.e. 031's `PREF_SCALES`.

## Acceptance criteria
- [ ] AC1 Storage. Given the migration, `person` gains `portion_scale double precision NOT NULL DEFAULT 1`. Every existing row reads 1, and no other column or row changes. There is no CHECK constraint (the expand-only lint rejects `ADD CONSTRAINT` on an existing table, ADR-055). Values are validated on write and read fail-closed (AC2).
- [ ] AC2 Domain (pure, in `packages/domain/src/servings/pref.ts`):
  - `parsePortionPref(input: unknown): Result<PortionPref, 'INVALID_PORTION', ServingIssueCode>` accepts only a plain object with exactly one key, `scale`, whose value is a finite number in `PREF_SCALES`. It reuses 031's `scaleIssues` (`notFinite` / `outOfBounds` / `badStep`). Any other key, a string number, `null` or an array is invalid.
  - `toPortionPref(raw: unknown): PortionPref` returns `{ scale: raw }` when `raw ∈ PREF_SCALES`, otherwise `DEFAULT_PORTION_PREF`. It is total, never throws, and is the only way a stored value is read.
- [ ] AC3 Read. Given a signed-in person with a household, when they call `GET /api/me/portion`, they get `200 { portion: { scale } }` with `cache-control: no-store`, read from their own row through `toPortionPref`. A stored off-grid value (e.g. 0.3, 'NaN') returns `{ scale: 1 }`.
- [ ] AC4 Write. `PATCH /api/me/portion` with body `{ scale }`:
  - **Valid**: returns `200 { portion: { scale } }` and `no-store`. It updates only the caller's `portion_scale` and `updated_at`.
  - **Invalid** (AC2, or malformed JSON): returns `400 { code: 'INVALID_PORTION' }` and writes nothing.
  - **Unauthenticated, no household or foreign origin**: same answers as `PATCH /api/me/sharing` (route coverage).
  - Neither route takes a person or household id, in the path, query or body.
- [ ] AC5 Eu control. Given `/eu`, there is a `section` named by its `h2` "Porção habitual", placed after the link list and before "Conta". It holds:
  - a `SelectField` labelled "Quanto costumas comer", whose seven options are `PREF_SCALES` in order with the labels in Copy;
  - a hint linked through `aria-describedby`;
  - a privacy note.
  The select shows the server value.
- [ ] AC6 Save on change (DR-30, no confirmation). A change sends `{ scale }` at once. While it is in flight, the select shows the new value and is `aria-disabled`; a further change is ignored and sends nothing.
  - **Success**: the cache takes the returned value and a `role="status"` region says "Porção guardada."
  - **Failure** (400/5xx/network): a danger `Notice` shows "Não foi possível guardar a porção. Tenta outra vez." The query is re-read, because the write may have been applied, and the select stays `aria-disabled` until that re-read succeeds. If the re-read also fails, the select stays held with "Não foi possível confirmar a porção guardada. Tentamos outra vez quando houver ligação." It is retried on reconnect or focus, as in 012f's `SharingSection`.
  - **Offline**: a warning shows "Precisas de ligação para mudar a porção." Nothing is sent and the select keeps the server value.
- [ ] AC7 States. While loading, the section shows the existing loading state (no layout jump at 360px). A load error shows "Não foi possível mostrar a tua porção." with `states.error.retry`. Offline with a cached value shows that value.
- [ ] Privacy:
  - The value is the subject's own, facet `portion` (ADR-020 meaning; not a diet category, ADR-033). It is read and written only for `scope.personId`.
  - `members()`, `GET /api/household`, `sdb.peer`, `McpScopedDb` / `MCP_CAPABILITY_KEYS` and the MCP digest never carry it. The other member sees its effect only through 031's `HouseholdServing.scale`, projected by `servingFacetMap` + `visibleFacets` (033).
  - Changing the value is app-only (not over MCP; same rule as the sharing switches, ADR-055).
- [ ] pt-PT copy / a11y: every string is in `pt-PT.ts` under `screens.me.portion.*` (i18n lint green); tu, sentence case, AO90, neutral wording (safety 6: no "pouco/muito", no judgement). The select is native, 44px tall, with 16px text, a visible label, hint and focus ring. There is no horizontal scroll at 360px or at 200% text. Axe is clean in light and dark. Status messages go to `role="status"` (DR-21), errors are never shown by colour alone (DR-15), and the Design rules checklist passes.
- [ ] Token budget: N/A. There is no MCP change; the token-budget test and the `MCP_CAPABILITY_KEYS` test stay unchanged and green.

## Design
- **Domain** (`packages/domain/src/servings/`):
  - `pref.ts`: `parsePortionPref` and `toPortionPref`.
  - `validate.ts`: export `scaleIssues` (no behaviour change).
  - Re-export from `servings/index.ts`. There is no new type: 031's `PortionPref` and `PREF_SCALES` are reused.
- **DB**:
  - `schema.ts`: `portionScale: doublePrecision('portion_scale').notNull().default(1)` on `person`, with a doc comment (own row only, read through `toPortionPref`).
  - Migration: `pnpm db:generate --name portion_scale` gives `ALTER TABLE "person" ADD COLUMN "portion_scale" double precision DEFAULT 1 NOT NULL;`. Number it after the latest on `develop` at implementation time; regenerate on rebase, since the journal is append-only (ADR-023).
  - Quarter steps are exact in binary floating point, so grid equality is safe.
- **Capability** (`server/db/scoped.ts`):
  - `portionPref(): Promise<PortionPref>` selects `portion_scale` where `id = scope.personId`.
  - `setPortionPref(pref)` re-validates with `parsePortionPref` (on failure it throws `ScopeViolation('invalid_query', 'person')` before any SQL), then updates only `portion_scale` (and `updated_at`, as `setSharing` does) on `id = scope.personId`.
  - Neither method is added to `McpScopedDb`, and `members()` is unchanged.
- **API** (`server/routes/me.ts`):
  - `GET /portion` and `PATCH /portion`, behind `requireScope`, using `readJsonBody`, with the codes in AC3/AC4.
  - Wired in the existing `meRoutes`; there is no new file.
- **Contract for 033b** (no code here): the week service's trusted `constraints` read builds every no-plan `EaterProfile` as `{ kind: 'noPlan', pref: toPortionPref(person.portion_scale) }`, in place of `DEFAULT_PORTION_PREF`. This applies to shared cells and to 030b personal slots. It is server-only and never serialised. 033b adds a contract test: B's pref of 2 changes only B's `HouseholdServing.scale`, and A's response shows it only under the `portion` / `mealName` facets. The backlog 033b note is updated.
- **Client**:
  - `src/me/portion.ts`: `PortionApi { get(): Promise<PortionPref>; set(scale: number): Promise<PortionResult> }`. The parser is strict: the scale must be in `PREF_SCALES`, otherwise a parse error, handled like a load error.
  - `portionKey = ['me', 'portion']`.
  - `RouterContext.portion` (default `createPortionApi()` in `createAppRouter`), with a fake in `src/test/fake-portion.ts`.
  - `src/me/PortionSection.tsx` holds the AC6 hold and re-read logic as a reduced copy of `SharingSection`'s pattern (one key). It is rendered in `screens/Eu.tsx`.
  - `PORTION_LABEL: Record<string, MessageKey>`, keyed by `String(scale)`. A test asserts it covers every `PREF_SCALES` value exactly.

## Copy (`screens.me.portion.*`)
`title` "Porção habitual" · `label` "Quanto costumas comer" · `hint` "Em doses da receita. Uma dose é o que a receita indica por pessoa. Conta para as quantidades e a lista de compras quando não tens plano alimentar ativo; com plano, as porções seguem o plano." · `sharedNote` "Nas refeições da casa, a outra pessoa vê a tua porção se partilhares as porções em Casa → O que partilho." · options `half` "Meia dose", `threeQuarters` "Três quartos de dose", `one` "Uma dose", `oneQuarter` "Uma dose e um quarto", `oneHalf` "Dose e meia", `oneThreeQuarters` "Uma dose e três quartos", `two` "Duas doses" · `saved` "Porção guardada." · `failed` "Não foi possível guardar a porção. Tenta outra vez." · `unconfirmed` "Não foi possível confirmar a porção guardada. Tentamos outra vez quando houver ligação." · `offline` "Precisas de ligação para mudar a porção." · `loadFailed` "Não foi possível mostrar a tua porção."

## Files
- Domain: `servings/pref.ts`, `servings/validate.ts`, `servings/index.ts`, `servings/pref.property.test.ts`.
- Server: `db/schema.ts`, `db/migrations/00NN_portion_scale.sql` + meta (generated), `db/scoped.ts`, `routes/me.ts`, `routes/portion.contract.test.ts`, `db/migrations.test.ts`, `db/scoped.property.test.ts`, `mcp/mcp-privacy.test.ts`.
- Client: `src/me/portion.ts`, `src/me/PortionSection.tsx`, `src/router.tsx`, `src/screens/Eu.tsx`, `src/i18n/pt-PT.ts`, `src/test/fake-portion.ts`, `src/screens/eu-portion.test.tsx`, `src/me/portion.test.ts`, `e2e/eu-porcao.spec.ts`.
- Docs: `docs/backlog.md`, `docs/progress.md`, `docs/domain-model.md` (PortionPref persisted), `docs/decisions.md` (ADR-082).
- Estimate: ~45 lines of domain source + 60 of tests; ~70 of server source + 200 of tests; ~170 of client source and copy + 150 of tests; ~50 of e2e. That is about 545 lines, excluding the generated migration snapshot.

## Test plan
- **Property** (fast-check, ≥ 200 runs):
  - For any number `x`, `parsePortionPref({ scale: x }).ok ⇔ x ∈ PREF_SCALES`.
  - Any extra key, or a non-object, is invalid.
  - `toPortionPref` is total over `fc.anything()`, always lands in `PREF_SCALES`, is the identity on the grid and gives 1 elsewhere.
  - `parsePortionPref(toPortionPref(r))` is always ok.
  - `validateEaterProfile({ kind: 'noPlan', pref: toPortionPref(r) })` is always ok.
- **Scoped suite**: for any scope and valid pref, `setPortionPref` changes exactly one row (the scope's) and only `portion_scale` / `updated_at`. An invalid pref throws before any SQL (no statement issued).
- **Contract** (PGlite; H1 = A owner + B partner, H2 = C):
  - A new person reads 1. Each `PREF_SCALES` value round-trips through PATCH then GET.
  - Invalid bodies all give 400 `INVALID_PORTION`, with the DB snapshot unchanged: 0.25, 2.5, 3, 1.1, "1", null, `{}`, `{ scale: 1, personId }`, an array, malformed JSON.
  - A's PATCH leaves B's and C's rows byte-identical (`to_jsonb` snapshot diff).
  - A stored 0.3 reads 1. `no-store` is set on both routes. The route-coverage test covers 401 and the origin guard.
  - `GET /api/household` member keys are unchanged after B sets 2.
  - The MCP digest for A is byte-identical before and after B sets `portion_scale = 2` (extend the existing `update person …` statements), and `MCP_CAPABILITY_KEYS` is unchanged.
- **Migration**: the statements are exactly the one `ADD COLUMN`. A person inserted before the migration reads 1 after it, and the lint passes.
- **Component** (fake `PortionApi`, axe):
  - It renders the server value, and the label map is exhaustive.
  - A change sends `{ scale }` only, then shows the status.
  - A change while in flight is ignored.
  - A failure shows the danger notice and holds the select until the re-read; a failed re-read shows `unconfirmed`.
  - Offline shows the warning and sends no request.
  - Load error with retry.
  - 360px and keyboard-only.
- **E2E** (Playwright, synthetic users):
  - A opens Eu, picks "Dose e meia" by keyboard, sees "Porção guardada.", reloads and still sees it.
  - B's Eu still shows "Uma dose".
  - Axe is clean in light and dark.

## Out of scope
- Using the pref in week generation (033b, per the contract above).
- A portion per meal or per day type; guests (036); "Ajustar" per meal (037).
- Setting or reading the pref over MCP (revisit with 035).
- Showing the other member's usual portion anywhere.
- Hiding the control for people with a plan; the hint covers it.

## Risks / notes
- Inference: with `share_portions` on, the other member can infer the usual portion from the shared servings, which is the intended ADR-020 behaviour. With it off, household cook totals still allow subtraction (accepted, ADR-036).
- Floating-point storage is safe only because every allowed value is a multiple of 0.25. Any future finer grid needs an ADR, and probably integer quarters.
- Fixtures are synthetic; never read `data/`.

## Owner questions (non-blocking; defaults taken, see ADR-082)
1. Labels: should options be in recipe doses ("Meia dose" … "Duas doses", the default), plates ("Meio prato") or bare numbers? Doses match the recipe's "Doses / Para N pessoas" field, which makes "1" concrete.
2. Placement: a section on Eu (default) or its own screen under Eu?
3. People with a plan: the control is shown to everyone and the value is used only without an active plan, explained in the hint (default). The alternative is to hide it while a plan is active.
4. Claude: changing the value is app-only for now (default). Should a later item let the person's own Claude set it?

## Decision record
ADR-082 in `docs/decisions.md`.
