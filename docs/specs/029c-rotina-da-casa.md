---
id: 029c
slug: rotina-da-casa
milestone: M2
critical: false        # UI over 029b's reviewed API; shared logistics only, the private part of the response is dropped by the parser; no auth, schema, scoping or nutrition maths
deps: [029b, 012c]
blocked_on: ""
---

# 029c — Rotina da casa: equipment and usual attendance

## Goal
The planner (030, shown by 033's "Gerar semana") reads the household context, but nothing in the app writes it, so every household plans with the defaults: no equipment at all (030 AC6 then rejects every oven or Bimby recipe) and everyone home for every meal (no lunch boxes, no office lunches out). This item adds Eu → "Rotina da casa" with the two sections that change a first plan the most: "Equipamento" and "Presenças habituais". Either member sets them once, in the app, with zero Claude usage (DR-1: it removes "tell the planner who is home" from every week). **Split** (the full 029 "Decided for 029c" screen is ~2,300 changed lines): **029c** (this) screen, API wiring, save model, equipment, usual attendance; **029d** who cooks + cooking rhythm; **029e** this week (one-off attendance, "Pouco tempo") + private "Doente"; **029f** recurring events + holidays and absences. Designs below; the proposed ADR is at the end.

## Acceptance criteria
- [ ] AC1 Entry. Given a member with a household, when they open Eu, then a 44 px row "Rotina da casa" (lucide `CalendarClock`, `aria-hidden`) directly under "Casa" goes to `/eu/rotina`. The screen sits under `_app`, has a 44 px back link "Eu" (`BackToEu`, or `BackLink` if 026b landed), `h1` "Rotina da casa", `document.title` "Rotina da casa · Prato", focus on the `h1` after navigation (DR-34), and the Eu tab stays `aria-current="page"`.
- [ ] AC2 Layout. Below the intro "O Prato usa a rotina da casa para planear refeições que encaixam no vosso dia a dia.", two sections in order, each an `h2` followed by the 14 px line "A casa toda vê e pode alterar isto." (lucide `Users`, `aria-hidden`) and its hint: "Equipamento", then "Presenças habituais".
- [ ] AC3 Equipment. A `fieldset` (legend "Equipamento") of 9 native checkboxes styled as chips, in `EQUIPMENT` order, labelled Forno, Micro-ondas, Air fryer, Bimby, Panela de pressão, Panela de cozedura lenta, Liquidificadora, Grelhador, Congelador. A checked chip shows a check icon and a filled style (not colour alone, DR-15). Hint: "Marca o que há na cozinha. O Prato só sugere receitas que dá para fazer com isto." Toggling sends `[{ op: 'setEquipment', item, enabled }]`. Unchecking Congelador while `rhythm.useFreezer` is true sends `setRhythm` (same rhythm, `useFreezer: false`) and `setEquipment` in **one** request, so it never fails with `needsFreezer`.
- [ ] AC4 Usual attendance. One `h3` block per member, the caller first ("{nome} (tu)"), then the others in `GET /api/household` order (names only, ADR-031). Each block lists the 7 days Monday→Sunday ("Segunda-feira" … "Domingo" as visible row labels). Each day has a lunch group (Casa / Fora / Marmita) and a dinner group (Casa / Fora; Marmita is never offered at dinner, 029 AC3). Each group is a `fieldset` of native radios with the visible legend "Almoço" or "Jantar" and the accessible name "Almoço de segunda, {nome}" (WCAG 2.5.3: starts with the visible text). Hint: "Como costuma ser uma semana normal. Marmita é almoço levado de casa." Changing a radio sends `[{ op: 'setPattern', memberId, weekday, meal, value }]`. Either member edits any member's pattern (ADR-016).
- [ ] AC5 Save model. Every change saves at once, with no "Guardar" button and no confirmation (all ops are idempotent sets; ADR-063 precedent). The control shows the new value within 0.1 s (DR-22): the displayed document is the cached server `context` with the pending ops applied by the domain's `applyHouseholdOps` (no parallel client logic). Writes are serialised (one in flight, TanStack mutation `scope`). Each section has one persistent live region: "A guardar…" while its writes are pending, then the success notice "Guardado." On success the response `{ context, rev }` replaces the cached one; once nothing is pending, the query is invalidated so a partner's edits show (DR-47).
- [ ] AC6 Write errors (shown in the section that sent the op; the pending op is dropped, so the control returns to the server value; server text is never rendered):
  - 400 `CONTEXT_INVALID` → the first issue's code through the exhaustive `ISSUE_MESSAGE: Record<ContextIssueCode, MessageKey>` (copy below), danger tone.
  - 409 `CONTEXT_CONFLICT` → "A rotina foi alterada ao mesmo tempo noutro telemóvel. O ecrã já mostra a versão mais recente: tenta outra vez." and a refetch.
  - network, 413, 5xx or a malformed body → "Não foi possível guardar. Tenta outra vez."; 401 → invalidate `me` (011b's session watch).
  - Offline (`onlineManager`): nothing is sent; warning "Sem ligação. Liga-te à internet para alterar a rotina." (DR-38).
  - Local apply fails (cannot happen through these controls) → the mapped message, nothing sent.
- [ ] AC7 Load states. The screen needs `GET /api/household/context` and `GET /api/household` (names). Until both resolve: `DelayedLoadingState` (300 ms, DR-35). Either failing (network, 5xx, malformed) → `ErrorState` with "Tentar outra vez"; 401 → invalidate `me`. With a cached copy offline, the screen renders under `OfflineBanner`; cold offline → `ErrorState`, refetch on reconnect. A pattern key with no matching household member is not shown; a member with no pattern key is not shown (fail closed).
- [ ] AC8 Strict parsing. `parseHouseholdContextResponse(body)` returns `{ context, rev }` only. It throws unless `rev` is an integer ≥ 0 and `validateHouseholdContext(context, Object.keys(context.pattern))` is ok. **`week` is dropped unread** (029e adds its parser), so the caller's private `week.own` never enters the client cache in 029c.
- [ ] Privacy: shared logistics only (ADR-016); the screen calls `/api/household/context[/ops]` and `/api/household`, never `/api/me/context`, and requests carry no person id except `memberId` inside `setPattern` (a household member, as 029b requires). Query key `['context', 'household']` is not `me`, so the session watch drops it on an identity change (unit test). E2E (two contexts): A's private `sick` mode, written through the API, appears in no response body, DOM text or title on B's side.
- [ ] pt-PT copy / a11y: every string in `pt-PT.ts` under `screens.routine.*`, plus top-level `equipment.*` and `weekdays.*` shared with 026b/029d (i18n lint green); tu, sentence case, AO90, neutral. Chips and radios ≥ 44 px with ≥ 8 px gaps (DR-4); a visible focus ring on each chip (the native input stays focusable, visually hidden only by the chip styling, never `display:none`). Radios move with arrow keys (native). No horizontal scroll at 360 px and 200 % text; axe clean in light and dark.
- [ ] Token budget: N/A (no MCP change); `token-budget.test.ts` untouched.

## Design
- **Domain (pure)**: none new. Reuse `EQUIPMENT`, `Weekday`, `Meal`, `Attendance`, `HouseholdContext`, `HouseholdOp`, `applyHouseholdOps`, `validateHouseholdContext`, `CONTEXT_ISSUE_CODES`/`ContextIssueCode`. The overlay calls `applyHouseholdOps(context, pendingOps, { memberIds: Object.keys(context.pattern), newId })` with a `newId` that set ops never call.
- **API / MCP / DB**: none; consumes 029b as is (`GET /api/household/context` → `{ context, rev, week }`, `POST /api/household/context/ops { ops }` → `{ context, rev }`).
- **UI**:
  - `src/context/api.ts`: `ContextApi { household(): Promise<StoredContext>; householdOps(ops: HouseholdOp[]): Promise<OpsResult> }`, `OpsResult = { ok: true, context, rev } | { ok: false, error: { status, code, issues? } | 'network' }`; `ContextLoadError(status)`, `ContextParseError`. 029e adds `me()`/`meOps()` and the week parser. Wired into `RouterContext` as `context` (default `createContextApi()`); fake `src/test/fake-context.ts` that runs the real domain `applyHouseholdOps` over an in-memory doc (so it cannot drift from 029b's rules).
  - `src/context/query.ts`: `householdContextQuery(api)` (`['context','household']`, `networkMode: 'always'`, `staleTime` 30 s, refetch on focus/reconnect); `useHouseholdContextWrite(section)`: the serialised mutation, the overlay (`useMutationState` over the `context` scope) and the per-section feedback state.
  - `src/context/errors.ts`: `ISSUE_MESSAGE`, `writeFailure(error): { tone, key }` (pure, total, AC6).
  - `src/lib/equipment.ts`: `EQUIPMENT_LABEL: Record<Equipment, MessageKey>` (026b reuses it instead of its own `screens.recipes.equipment` map; whichever lands second adopts the first's).
  - `src/screens/Rotina.tsx` (route `tab('/eu/rotina', Rotina)`), `src/context/EquipmentSection.tsx`, `src/context/PatternSection.tsx`, `src/components/choice-chip.tsx` (native checkbox/radio inside a chip label; reused by 029d–f). Eu gets the row. `Notice`, `DelayedLoadingState`, `ErrorState`, `householdQuery` reused; no React Aria component, no new dependency.
- **Copy** (`screens.routine`): row/title "Rotina da casa"; intro and shared line as AC2; `equipment.title` "Equipamento", `equipment.hint` (AC3); `pattern.title` "Presenças habituais", `pattern.hint` (AC4), `pattern.self` "{nome} (tu)", `pattern.group` "{refeição} de {dia}, {nome}", `meal.lunch` "Almoço", `meal.dinner` "Jantar", `attendance.home` "Casa", `attendance.out` "Fora", `attendance.lunchbox` "Marmita"; `status.saving` "A guardar…", `status.saved` "Guardado."; errors as AC6. `weekdays.long.*` "Segunda-feira" … "Domingo", `weekdays.inName.*` "segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo". `equipment.*` as AC3. `ISSUE_MESSAGE` (all 18 codes; 029d–f use the specific ones):
  - `unknownMember` → "Esta pessoa já não faz parte da casa. Atualiza a página para ver a casa atual."
  - `emptyBatchDays` → "Escolhe pelo menos um dia para cozinhar em lote."
  - `needsFreezer` → "Para congelar porções, marca primeiro o Congelador no equipamento."
  - `tooMany` → "Já há demasiadas entradas. Remove algumas antes de adicionar mais."
  - `rangeOrder` → "A data de fim tem de ser igual ou depois da data de início."
  - `rangeTooLong` → "Escolhe um período de 62 dias no máximo."
  - `blank` → "Escreve um nome."
  - `tooLong` → "Usa 60 caracteres no máximo."
  - every other code → "Não foi possível guardar esta alteração. Atualiza a página e tenta outra vez."
- **Size**: ~640 changed lines (screen and sections ~200, api/query/errors ~170, chip ~30, catalog ~60, router/Eu/fixtures ~20, unit tests ~180, e2e ~90, docs ~15). If it passes 750, the overlay becomes "control disabled while its op is in flight" and the overlay moves to 029d.

### Decided for 029d (who cooks + cooking rhythm; deps 029c; not critical)
- "Quem cozinha" (`h2`, after "Equipamento"): a list of 7 days (not a table at 360 px); per meal a native `<select>` "Quem cozinha" ("Qualquer um" = `either`, then names, self as "{nome} (tu)"; hidden with one member) and a native `<select>` "Tempo para cozinhar" over 0, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240 min ("Sem tempo para cozinhar" for 0, `formatMinutes` for the rest, shared with 026b in `src/lib/format-minutes.ts`); a stored value off the ladder is added as an extra option. A select replaces 029's stepper: one request per change and the native wheel on iOS. Hint: "Com {n} min ou menos, o Prato sugere pratos rápidos ou sobras." (`n = QUICK_MAX_MINUTES`). Op `setCooking`.
- "Ritmo de cozinha": radios "Cozinhar todas as refeições" / "Cozinhar uma vez, comer duas" / "Cozinhar a cada poucos dias" / "Cozinhar em lote" with one-line hints; with "em lote", day checkboxes (max 3, the rest `aria-disabled` with "Escolhe até 3 dias."), choosing it with no days prefills Sunday (DR-2); select "A comida feita aguenta no frigorífico" 1–4 dias; native switch "Congelar porções" only when Congelador is on. Op `setRhythm` with the whole rhythm. 028's onboarding reuses these sections.

### Decided for 029e (this week + private "Doente"; deps 029c; not critical, privacy e2e required)
- "Esta semana": the resolved week (`week.days`, never `week.own` of anyone else) with the same chips per member and meal for this week's dates; a change sends `setAttendance` (one date), "Repor" clears it (`value: null`); a value from `event`/`away`/`holiday` shows its source in text. "Pouco tempo" per member and day: native switch that sends `setBusy` with 15 min, or `null`.
- "Só para ti" with "Só tu vês isto.": "Doente" date range (from/to, ≤ 62 days) via `/api/me/context/ops`; turning it on shows the pre-ticked checkbox "Marcar também que fico em casa e não cozinho (a outra pessoa vê só isso, sem o motivo)", which adds separate household ops (`setAttendance` home + `setBusy` 0) in a second request. `freeMeal` has no control (031). Submit disabled while saving (create ops are not idempotent, 029b). E2E: B's DOM and responses never contain A's "Doente".

### Decided for 029f (recurring events + holidays/absences; deps 029c; not critical)
- "Eventos que se repetem": list + create form (nome, primeira data, todas as semanas / de 2 em 2 semanas, até (opcional), refeição, quem, efeito "Comem fora" / "Pouco tempo" + minutos); "Remover" happens at once with "Desfazer" (re-`putEvent` with the same id, DR-30). "Férias e ausências": `holiday` ("Férias: em casa, sem marmitas") and `away` ("Ausência: ninguém come em casa") with a date range; same remove/undo. Labels are plain text (029a rule) and visible to the household.

## Test plan
- **Property tests** (fast-check, fixed seed, `apps/app`): `writeFailure` is total over any status × code × issues and never returns a raw code; the overlay equals the server response when the same ops succeed (`applyHouseholdOps` over `validHouseholdArb`, reusing the domain arbitrary).
- **Unit / component** (Vitest + Testing Library, `fake-context.ts`, synthetic members `m-a`/`m-b`, names "Ana"/"Bruno"): parser keeps only `context`/`rev`, drops `week` (a body whose `week.own` holds a marker id leaves no trace in the cache) and throws on a bad `rev` or an invalid doc; AC3 op shapes, Congelador + `useFreezer` sends both ops in one request; AC4 group names, no Marmita at dinner, caller first, one-member household; AC5 optimistic value before the response, serialised order, "Guardado." in the right section; AC6 each branch (400 per code, 409 refetch, network, offline sends nothing, 401 invalidates `me`); AC7 states; identity switch removes `['context', …]`; label maps cover every `EQUIPMENT`, weekday and `CONTEXT_ISSUE_CODES` value.
- **Contract tests**: none new (029b's pin the API); `fake-context.ts` fixtures pass `parseHouseholdContextResponse`.
- **E2E** (`e2e/rotina.spec.ts`, `mobile-360` only, skipped when `EXTERNAL`; contexts `STATE.a` and `STATE.b`; every write is an idempotent set, so reruns are safe):
  1. A: Eu → "Rotina da casa" (h1 focused, Eu tab current), checks "Forno" → "Guardado.", reload → still checked.
  2. B (second context): in B's own block sets "Almoço de segunda, {B}" to Marmita → "Guardado.". A reloads → that radio is checked in A's view.
  3. Privacy: A posts `/api/me/context/ops` `putPrivateMode` `sick` with a marker id `e2e-sick-<rand>` over this week's dates; A's own `GET /api/household/context` shows it in `week.own` (control). B opens `/eu/rotina` with a response listener: no body B receives, no DOM text and no title contains the marker id or those dates. A removes the mode at the end.
  4. axe light and dark at 360 px, no horizontal scroll, keyboard pass (Tab to a chip, Space toggles; arrows move a radio group). Add `/eu/rotina` to `ROUTES` in `e2e/fixtures.ts`.

## Out of scope
029d–029f sections (above); `freeMeal` UI (031); Semana attendance chips (033); `plan.set_attendance` (035); suggestion cards on change (038); activity log of who changed the routine (046); guests (036); breakfast and snack attendance.

## Risks / notes
- **`critical: false`**: 029b (critical, reviewed) enforces scoping and the shared/private split; this screen reads shared logistics only and drops `week` unread. 029e touches the private document and its spec must re-check this flag (recommended: still false, with its privacy e2e).
- **Partner edits**: last write wins per op (ADR-016); the 30 s stale time and focus refetch keep the screen fresh; 046 later shows who changed what.
- **Long screen**: 14 attendance groups per member. Day rows keep it scannable; if 033's usability check finds it too long, collapse each member block in a native `<details>` (no new pattern).
- Fixtures and names are synthetic; never read `data/`.

## Decision record
ADR-068 in `docs/decisions.md`.
