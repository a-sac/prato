---
id: 023
slug: plan-review
milestone: M2
critical: true         # 023a: plan authority (how app edits label targets dietitian vs estimated; safety 2/3b, ADR-037); 023b: person diet-data routes and the only activation path (privacy boundary, safety 2/10). 023c–023g are critical: false (UI over 023b's reviewed API; no scoping, auth or maths of their own)
deps: [022b]           # 023a: 020a, 022a · 023b: 023a, 022b · 023c: 023b · 023d: 023c · 023e: 023c · 023f, 023g: 023e
blocked_on: ""
---

# 023 — Plan review: diff against the active version, activation, structured editor

The item is about 3,800 changed lines, so it is split into seven sub-items on `feat/023x-…` branches. The planner's caller records the split in `docs/backlog.md`.

| Item | Scope | Critical | Size (lines) |
|---|---|---|---|
| 023a | Domain: diff, per-part edit, draft projections | yes | ≈ 520 |
| 023b | API `/api/me/plan` (GET, edits, activate, discard), the activation module, privacy contract tests | yes | ≈ 600 |
| 023c | Read-only review screen: Eu row, states, diff, estimates, warnings, notes | no | ≈ 580 |
| 023d | Activate and discard, plus e2e | no | ≈ 420 |
| 023e | Editor foundation: flow, issue and warning messages, daily targets, tolerance and notes | no | ≈ 560 |
| 023f | Slot editor | no | ≈ 520 |
| 023g | Group and rule editors | no | ≈ 600 |

## Goal
Plans reach Prato as drafts, either from the person's own Claude (022b) or typed in the app. Prato never activates a plan by itself (safety 2), so this item is the human step. The person sees:
- what the draft changes compared with the plan in force;
- which targets are estimates rather than printed values (ADR-037).

They fix misreads one meal, group or rule at a time, then activate or discard the draft. A 150 g read as 15 g passes the bounds check, so only this review catches it (022 Risks). The item also unblocks 024 (the real plan), 025e and the planner's use of the active rules.

## Acceptance criteria
**023a — Domain (pure, `packages/domain/src/plan-rules/`)**
- [ ] AC1 Diff. `diffPlanRules(base: PlanRulesContent | null, next): PlanDiff`.
  - Matching keys: slots by `kind` + sorted `dayTypes`; groups and rules by `id`; daily targets by day type × macro. `tolerance` (effective pct) and root `notes` are scalars.
  - Daily rows (amended, PR 99): when only one side stores `daily.training`, both sides' training rows are read through the training → rest fallback (`dailyTargetsFor`), so adding, dropping or partially replacing the block shows the targets training days actually gain, lose or change. A changed daily target has the single field `target` (the whole `Target`).
  - Each item is `added {after}`, `removed {before}` or `changed {before, after, fields}`, where `fields` lists only the changed leaves:
    - slot: `exchange:<groupId>` portions (`null` when absent), `target:<macro>` (the whole `Target`, labels included), `notes`;
    - group: `name`, `equivalent:<food>` (grams, measure);
    - rule: `text`, `min`, `max`, `per`, `subject`.
  - `unchanged` holds a count per section.
  - Order is fixed: slots in `SLOT_ORDER`, then groups and rules in `next` order, with removed items last.
- [ ] AC2 Diff invariants.
  - `diffPlanRules(x, x)` has no changes.
  - With `base = null`, every item and every daily target is `added`.
  - The diff's keys are the union of both sides' keys: `added` ⇔ the key is only in `next`; `removed` ⇔ it is only in `base`. For daily rows, "keys" are the effective keys of AC1's fallback rule when the training block is on one side only.
- [ ] AC3 Edit. `applyPlanEdit(base, edit): Result<PlanRulesContent, 'invalid' | 'badIndex', PlanIssueCode>`. `PlanEdit` is one of:
  - `{ kind: 'slot'|'group'|'rule', index: number|null, item: DraftSlot|DraftGroup|DraftRule|null }` (a `null` index appends; a `null` item removes);
  - `{ kind: 'daily', daily: { rest; training? } }`;
  - `{ kind: 'general', tolerancePct: number|null, notes: string|null }`.

  Out-of-range indices, or a `null` index with a `null` item, give `badIndex`. The result must pass `validatePlanRules`; otherwise the outcome is `invalid`, with issues at content paths (e.g. `slots[2].exchanges[0].portions`).
- [ ] AC4 Locality. Every part the edit does not name (other items, `daily`, `tolerance`, `notes`) is `===` its counterpart in `base`.
- [ ] AC5 Labels (ADR-037).
  - In the edited part, a target whose `min`, `max` and estimated flag equal the base target at the same position keeps the base object, so a Claude estimate keeps `claude-import`. The base target's flag is "source is not `dietitian`" (amended, PR 99), so an unchanged `derived` target keeps its label too.
  - Any other target goes through 022a's labelling, exported as `labelTarget(t, method)`: unmarked → `dietitian`/`confirmedByDietitian`; `estimated: true` → `estimated`/`pending` with `APP_ESTIMATE_METHOD = 'app-entry'`.
  - No edit can yield `derived`.
  - An equivalent whose `food` text is unchanged keeps its `foodId`.
- [ ] AC6 Projections. `toDraftSlot`, `toDraftGroup`, `toDraftRule` and `toDraftDaily` map every target whose `source` is not `dietitian` (`estimated` and `derived`) to `estimated: true`, as `toDraftMacros` does (ADR-077; amended, PR 99), and drop `foodId`. Only `dietitian` targets are unmarked. For valid `c`, `applyPlanEdit(c, { kind, index: i, item: toDraftX(c[i]) })` deep-equals `c`. `EMPTY_PLAN` (no groups, slots or rules; `daily: { rest: {} }`) validates clean.
- [ ] Privacy and purity: no signature takes a person id; deep-frozen inputs never throw; issues carry only code, path and numeric params (020 P4).

**023b — API (`server/routes/plan.ts` at `/api/me/plan`, behind `requireScope`)**
Every response sets `cache-control: no-store`.
- [ ] AC7 `GET` → 200 `{ today, active: V|null, draft: V|null }`, with `V = { version, rev, source, basedOn, effectiveFrom, activatedAt, updatedAt, content }`.
  - `rev` is `updatedAt` as an ISO string with milliseconds; it is the CAS token.
  - `today` is the household date (`localIsoDate`, `HOUSEHOLD_TIME_ZONE`).
  - The response never includes superseded versions, row ids or `personId`.
- [ ] AC8 `POST /draft/edits`, body exactly `{ expect: { version, rev } | null, edit }`.
  - `parsePlanEdit` is strict zod reusing 022a's sub-schemas. It returns at most 25 `badShape` issues, and an unknown key such as `personId` is `badShape`.
  - `editDraftFor` runs in one transaction:
    1. `expect` must match the open draft, and `null` means there is none. Otherwise the response is 409 `PLAN_DRAFT_CHANGED`.
    2. `base = draft ?? active ?? EMPTY_PLAN`, then `applyPlanEdit`, then domain `saveDraft` with `source = draft?.source ?? 'manual'`.
    3. The write is guarded by `updated_at = rev`. It creates the `nutrition_profile` if it is missing and reuses `saveOnce`.
  - Responses:
    - 200 `{ draft: V }`;
    - 400 `PLAN_INVALID {issues}`, `PLAN_BAD_INDEX` or `INVALID_BODY {issues?}`;
    - 409 as above;
    - 413 over 64 KB.
- [ ] AC9 `POST /draft/activate`, body exactly `{ version, rev, effectiveFrom? }` (default `today`).
  - `server/plan-activation/activate.ts` runs in one transaction: `loadHistory`, then domain `activateDraft`, then it writes `changed` in order. Each write is guarded: the superseded row by `id` + `status='active'`; the activated row by `id` + `status='draft'` + `updated_at = rev`.
  - Responses:
    - 200 `{ active: V }`;
    - 404 `PLAN_DRAFT_NOT_FOUND` with one byte-identical body for no draft, another version, `notFound`, `notDraft` or `personMismatch`;
    - 409 `PLAN_DRAFT_CHANGED` for a `rev` mismatch, a lost guard or `23505`;
    - 400 `PLAN_DATE_INVALID` for `badDate` or a date after `today` (ADR-026: activation is immediate), `PLAN_DATE_BEFORE_ACTIVE {activeFrom}`, or `PLAN_INVALID {issues}`;
    - 500 for `corruptHistory`, logging the code only.
  - The superseded content is byte-identical before and after.
- [ ] AC10 `POST /draft/discard {version, rev}` deletes only the caller's row with `status='draft'`, that version and that `rev`, and returns 204 (404/409 as in AC9). Active and superseded rows are never deleted.
- [ ] AC11 Authority.
  - In production code, only `server/plan-activation/activate.ts` imports `activateDraft`, and only `routes/plan.ts` imports that module. Nothing in `server/mcp/**` or `server/plan-rules/**` imports either.
  - A lint-style test enforces this and replaces 022a's ban.
  - The MCP `plan_rules` contract and the budget samples are unchanged.
- [ ] Privacy (023b). Scoping is structural: no person id in the URL or the body, and `c.var.sdb` is passed only as `PlanStoreDb`, never `peer`. Fixture: H1 = A, B; H2 = C.
  - B's GET is `{ active: null, draft: null }` while A has both, even with A's `share_plan` on (ADR-074: plan rows are `self`).
  - B's activate or discard with A's `version`/`rev` returns a 404 byte-identical to one for a random version. B's edits with A's `expect` return a 409 byte-identical to one for any wrong `expect`.
  - Snapshot diffs show that A's and C's rows never change on any of B's calls.
  - A forged `personId` gives `INVALID_BODY` and writes nothing.
  - A logger spy shows no `§`, plan text, `rev` or id.
  - Covered: 401 without a session, 403 from the origin guard on every POST, and 403 `no_household`.

**023c — Review screen `/eu/plano`**
- [ ] AC12 Entry. An Eu row "Plano alimentar" (`ClipboardList` icon) leads to the screen. The screen has `BackToEu`, the `h1` "Plano alimentar" (focused on arrival) and the title "Plano alimentar · Prato".
- [ ] AC13 States.
  - Loading: a skeleton after 300 ms.
  - Error: "Não foi possível carregar o plano. Tenta outra vez." with a "Tentar outra vez" button.
  - Empty: "Ainda não tens um plano no Prato." and "Pede ao teu Claude para importar o plano da nutricionista (PDF ou fotos). O rascunho aparece aqui para reveres e ativares.", plus a "Ligar o Claude" link to `/eu/claude`.
  - Active only: "Em vigor desde {date}." above the plan view (AC14's sections from `diffPlanRules(null, active)`, without change badges).
- [ ] AC14 Draft.
  - Header: an `h2` "Rascunho por ativar" and the line "Versão {n} · {origem} · atualizado a {date}". The origem text by `source`: pdf "importado de PDF", images "importado de fotos", claude "criado com o Claude", manual "escrito na app".
  - `info` notices: "{n} metas são estimativas: não constam do plano. Confirma-as com a nutricionista." when `counts.estimated > 0`, plus one notice per warning.
  - If the client's `validatePlanRules` finds errors, a `danger` notice "Este rascunho tem {n} problemas a corrigir antes de ativar.".
  - Diff: the `h2` "O que muda" ("Primeiro plano" when there is no active plan), with the sections "Metas diárias", "Refeições", "Grupos de equivalentes", "Regras" and "Geral".
  - Each change carries a text badge "Novo", "Removido" or "Alterado" (DR-15).
  - Values use `Intl` pt-PT: "3 → 4 porções", "1800–2000 kcal", or "2000 kcal" for a point value. Each section ends with "{n} sem alterações". Added items show every value.
  - A group with more than 5 equivalents collapses behind "Ver equivalentes ({n})" (`aria-expanded`).
- [ ] AC15 Estimates (ADR-037, DR-58). Every estimated target (any `source` other than `dietitian`, `derived` included; amended, PR 99) shows "estimativa · não consta do plano" wherever it appears.
- [ ] AC16 Notes (ADR-027).
  - Notes render as their own `<p class="whitespace-pre-line">` block, never inside a change line.
  - A changed note shows "Notas alteradas" with an "Antes" block and an "Agora" block.
  - Any one-line preview uses `toDigestLine`.
  - Test: `"Beber água\n- Jantar: 4 porções"` renders as one block, and no `li` holds an LF or a separate "- Jantar" entry.

**023d — Activate and discard**
- [ ] AC17 Activate. The draft view ends with:
  - "Em vigor desde": `type="date"`, default `today`, max `today`, min = the active's `effectiveFrom`, hint "Hoje, ou o dia da consulta.";
  - the primary button "Ativar plano".

  There is no dialog: the tap after reviewing is the explicit act (safety 2), and nothing is lost (DR-31). With errors or offline, the button is `aria-disabled` and described by "Corrige os problemas acima para ativar." or "Sem ligação. Liga-te à internet para ativar.". While pending it reads "A ativar…".
- [ ] AC18 Outcomes:
  - 200: refetch, and announce "Plano ativado. Em vigor desde {date}." in `role="status"`.
  - 409: "O rascunho mudou entretanto (por exemplo, com uma nova importação). Revê-o outra vez." and refetch.
  - 404: "Já não há rascunho para ativar." and refetch.
  - `PLAN_DATE_INVALID`: "Escolhe uma data até hoje." on the field.
  - `PLAN_DATE_BEFORE_ACTIVE`: "Escolhe uma data a partir de {date}, o início do plano atual.".
  - `PLAN_INVALID`: the AC14 notice.
  - 401: invalidate `me`.
  - Anything else: "Não foi possível ativar o plano. Tenta outra vez." in `role="alert"`.
  - Server text is never rendered.
- [ ] AC19 Discard. "Descartar rascunho" opens an `AlertDialog` with 024's copy under `screens.plan.discard.*`: "Descartar este rascunho?", "O plano ativo não muda.", "Descartar", "Cancelar" (initial focus).
  - Success: "Rascunho descartado" (status), then the active or empty state. 404 and 409 are handled as in AC18.
  - This is 024's "only if 023 lacks discard" item, at AC10's route rather than `DELETE …/:id`.

**023e–023g — Structured editor `/eu/plano/editar/…`**
- [ ] AC20 Flow (023e).
  - Each screen edits one part and sends one `PlanEdit`, with `expect` taken from the cached GET (`null` when there is no draft, so the first edit of the active plan creates a draft).
  - The client pre-checks with `applyPlanEdit`.
  - Success: `replace` to `/eu/plano` with "Rascunho guardado. Revê e ativa quando estiver pronto.".
  - 409: "O rascunho mudou entretanto. Volta ao plano para veres a versão atual.", keeping the typed values (DR-26).
  - Offline: the AC17 hint.
  - Entry points: "Editar" next to each item, "Metas diárias" and "Geral"; "Editar plano" (active only); "Escrever o plano à mão" (empty state).
- [ ] AC21 Targets and general (023e).
  - `metas`: per macro (Energia (kcal), Proteína (g), Hidratos de carbono (g), Gordura (g), Fibra (g)):
    - "Mínimo" and "Máximo" (`inputmode="decimal"`): one value makes a point target; both empty means no target.
    - The checkbox "Estimativa (não consta do plano)", off by default (DR-2).
  - The toggle "Metas diferentes em dia de treino" adds a training block.
  - `geral`: "Margem de tolerância (%)" (0–25, hint "Se ficar vazio, usa 10%.") and the textarea "Notas do plano".
- [ ] AC22 Messages (023e). `screens.plan.issues` is a `Record<PlanIssueCode, …>` and `screens.plan.warnings` a `Record<PlanWarningCode, …>`, so a missing code fails the typecheck. Each issue shows on its field, and focus moves to the first one. Paths outside the edited part, `badSlug` and `unknownKey` show the form notice "Não foi possível guardar. Tenta outra vez.".
  - outOfBounds: "Usa um valor entre {min} e {max}."
  - notFinite: "Escreve um número, por exemplo 250 ou 1,5."
  - badStep: "Usa quartos de porção, por exemplo 0,5 ou 1,25."
  - badShape and blank: "Preenche este campo."
  - unknownGroup: "Este grupo não existe no plano. Escolhe outro." When removing a group: "Este grupo ainda é usado numa refeição. Tira-o primeiro dessa refeição."
  - duplicateId: "Já existe um item com este nome. Usa outro."
  - emptyGroup: "Adiciona pelo menos um equivalente."
  - duplicateFood: "Este alimento já está neste grupo."
  - slotClash: "Já há uma refeição deste tipo nestes dias."
  - emptyDayTypes: "Escolhe pelo menos um tipo de dia."
  - ruleNoBound: "Indica um mínimo, um máximo ou os dois."
  - minAboveMax: "O mínimo não pode ser maior do que o máximo."
  - tooMany: "Chegaste ao máximo de {max}."
  - tooLong: "Usa no máximo {max} caracteres."
  - estimateNotRange: "Uma estimativa precisa de um intervalo: o mínimo tem de ser menor do que o máximo."
  - badText: "Este texto tem caracteres que não podem ser guardados. Apaga-os e tenta outra vez."
  - Warnings (`info` tone, never blocking):
    - lowDailyEnergy: "A energia diária indicada está abaixo de 1200 kcal. Confirma que é o valor do plano."
    - macroEnergyMismatch: "A energia indicada não bate certo com as macros. Confirma os valores no plano."
- [ ] AC23 Slot editor (023f), `refeicao/$index` (`nova` to add):
  - select "Refeição": Pequeno-almoço, Meio da manhã, Almoço, Lanche, Jantar, Ceia, Antes do treino, Depois do treino;
  - "Dias": "Dia de descanso", "Dia de treino";
  - rows of "Grupo" (select from the plan's groups) + "Porções" (hint "Em quartos: 0,25, 0,5, 0,75…"), with "Adicionar grupo" and "Remover";
  - optional targets as in AC21, and "Notas".

  "Remover refeição" opens an `AlertDialog`: "Remover esta refeição do rascunho?", "O plano ativo não muda.", "Remover", "Cancelar".
- [ ] AC24 Group and rule editors (023g).
  - Group: "Nome", plus rows of "Alimento", "Gramas" and "Medida (opcional)", with add and remove. The id is a unique slug made from the name, never shown or changed. Removing a group works as in AC23.
  - Rule: "Contagem" or "Nota".
    - Contagem: "Grupo" (an existing tag subject is read-only, "Etiqueta: {id}"), "Período" (Por dia / Por semana), "Mínimo" and "Máximo" (integers), "Texto".
    - Nota: "Texto".
  - Rule ids are the first unused `rN`.
- [ ] pt-PT / a11y (023c–g):
  - Every string is under `screens.plan.*` (tu, AO90, sentence case).
  - Native fields with visible labels; errors linked by `aria-describedby`.
  - Targets ≥ 44 px; works at 360 px and 200 % text.
  - axe is clean in light and dark, with errors shown.
  - DR-1 and DR-55 apply: nothing from the other member appears.
- [ ] Token budget: N/A (no MCP change; AC11 pins it).

## Design
- **Domain (023a)**: `plan-rules/diff.ts` (`PlanDiff`, `ItemDiff<T>`, `FieldChange`, `diffPlanRules`) and `plan-rules/edit.ts` (`PlanEdit`, `applyPlanEdit`, `toDraft*`, `EMPTY_PLAN`, `APP_ESTIMATE_METHOD`). `import.ts` exports `labelTarget`, and `fromDraftInput` behaves the same. All are re-exported from `index.ts`.
- **Server (023b)**:
  - `plan-rules/store.ts`: `saveOnce` takes a `prepare(history)` step; add `editDraftFor` and `discardDraftFor` (both touch draft rows only).
  - `plan-rules/parse.ts`: `parsePlanEdit`.
  - New: `plan-activation/activate.ts` and `routes/plan.ts`.
  - `app.ts` mounts `/me/plan` before `/me`; add the routes to `route-coverage.test.ts`. No migration.
- **Client (023c–g)**:
  - `src/plan/api.ts` (`PlanApi`: `get`, `edit`, `activate`, `discard`) parses strictly: content must pass `validatePlanRules`, and `badShape` or `unknownKey` there means malformed, so the screen shows the error state.
  - `src/plan/`: `query.ts` (`['me', 'plan']`), `format.ts`, `PlanDiffView.tsx`, `ActivateSection.tsx`, and pure `editor-form.ts` and `editor-issues.ts`.
  - Screens: `Plano.tsx` and `PlanoEditar{Metas,Geral,Refeicao,Grupo,Regra}.tsx`.
  - `RouterContext.plan`, with `src/test/fake-plan.ts`.
  - The diff runs in the client through the domain; there is no diff route.
- **Docs**: `backlog.md` (split), `progress.md`, `domain-model.md` (`app-entry`), `RUNBOOK.md` (024 step 3 screens), the ADR below.

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs, using `validPlanArb`):
  - D1: identity and the key union.
  - D2: determinism, and frozen inputs never throw.
  - D3: `diff(a, apply(a, e))` changes only the part `e` names.
  - E1: locality.
  - E2: an unchanged value keeps its target (`===`); a changed one is `dietitian` or `app-entry`; nothing is ever `derived`.
  - E3: round trip.
  - E4: `ok` ⇔ valid, and a failure leaves `base` deep-equal.
  - E5: no `§` in issues.
- **Store and contract tests** (pglite, 012 harness, A/B/C):
  - AC7–AC11.
  - CAS races: edit vs edit, edit vs MCP `save_draft`, activate vs re-import.
  - Every Privacy bullet, with snapshot diffs and the logger spy.
  - The import allow-list.
  - An async property over random edit/activate/discard sequences for A and B: ≤ 1 draft and ≤ 1 active per person; superseded content is unchanged; B never changes A's rows.
- **Client unit tests**: the parsers; `editor-issues` (every code maps to a field or the form, and no raw code is ever shown); `format.ts`; AC16.
- **E2E** (axe, 360 px, synthetic harness):
  - 023d: seed a draft via the API, review it, activate it; discard it and check focus returns; B sees the empty state.
  - 023e–g: edit a target, portions and grams, check that each shows in "O que muda", then activate.

## Out of scope
- Version history and restoring a superseded version.
- Showing a shared plan to the partner (ADR-074: `self`).
- Flagging meals that no longer fit.
- Derived targets (025a) and plan fit (025e).
- Reordering slots.
- Editing tag subjects.
- Any MCP change.

## Risks / notes
- **Concurrency**: Claude can overwrite the draft during a review. The `rev` CAS on edit, activate and discard stops an unseen version from being activated, edited over or deleted. `rev` is written as a JS `Date`, so its milliseconds round-trip exactly.
- **Order**: 023b changes `store.ts` and lands after 022b (narrowed MCP `transaction`). 023a can start now.
- **Size**: if an item passes ~650 lines, its e2e or the 023g rule form moves to a follow-up letter.
- Fixtures are synthetic; never read `data/`.

## Owner questions (defaults applied; none blocks)
1. Does a value typed in the editor count as the dietitian's? **Yes, unless "Estimativa" is ticked.** The person is transcribing their own plan, and untouched Claude estimates keep their label.
2. Can a plan take effect from a future date? **No.** It takes effect today or earlier (ADR-026).
3. Should activation ask for confirmation? **No.** The tap after the review is the explicit act, and superseded versions are kept.
4. When "Plano alimentar" is shared, does the partner see the active plan? **Not in 023.** A later item designs the projection (ADR-074).

## Decision record
ADR-075 in `docs/decisions.md` (proposed until the owner approves 023a/023b).
