---
id: 025b2b
slug: body-peer-view
milestone: M2
critical: true         # privacy boundary between household members: first production peer read of person-private body data (safety 10, ADR-033, ADR-062)
deps: [025b2]          # also uses 012d (`sdb.peer`) and 012f (switches), both done
blocked_on: ""
---

# 025b2b — Peer view of measurements, training and goal (domain + API here; screen is 025b2c)

The whole item is about 1,000 changed lines, so it splits like 025b: **025b2b** (this build, critical: pure projection, `PEER_CATEGORY` entries, `GET /api/peer/body`, isolation tests; ~600 lines, more than half tests) and **025b2c** (read-only screen pt-PT, ~400 lines; designed below). The split is to be recorded in `docs/backlog.md` (not edited by this spec). A, B = the two members of one household (A the subject, B the viewer); C = a member of another household.

## Goal
ADR-033 lets a person share diet data per category, but `body_measurement` and `estimate_profile` are still `'self'` (ADR-100, ADR-103), so the Medidas, Treino and Objetivos switches open nothing. This item gives B a read-only view of what A chose to share, and nothing else: each response field comes from a closed allowlist, each section is gated in SQL by A's switch at that instant (ADR-062), and estimate-derived numbers never cross (ADR-099). The default is the most private reasonable option; anything not listed below is `self`.

## Facet map (what B may see of A; anything absent is never served)
| Field (source) | Class | B gets |
|---|---|---|
| Direction of change of weight, body fat, waist | `measurementsTrend` (Medidas = trend) | one `Trend` per metric from `sdb.peer.trend` (direction + two week Mondays); no value, count or day |
| `measured_on`, `weight_g`, `body_fat_permille`, `waist_mm` | `measurements` (Medidas = full) | the 30 newest dated entries as kg / % / cm; no paging, no older history |
| `training_days_per_week`; `training_day[].kind`, `.minutes` | `training` | days per week; kind and minutes of the typical day's sessions (≤ 3) |
| `goal` (closed list) | `goals` | the goal id |
| `sport_context` (free text) | `self` | never |
| `training_day[].intensity`, `daily_activity` | dropped by the projection / `self` | never (estimate inputs, not named by ADR-033) |
| `sex`, `birth_year`, `height_mm` | `self` (stricter than 012b's `measurements`) | never (only useful for estimates, which do not cross) |
| `review` snapshot and the review status | `self` | never (the snapshot holds weight and body fat; the label has no meaning without the estimate) |
| Estimates: kcal / protein ranges, BMR, methods, `basis`, flags, targets card, whether an estimate exists | never read for B | never (ADR-099: they give the weight back) |
| Composition (025b4a `body_composition`: fat mass, muscle, fat-free mass, WHR, visceral fat level, device BMR; the `composition` key on own reads) | `self` at every level | never |
| `id`, `person_id`, `source`, `created_at`, `updated_at` | `self` | never |

## Acceptance criteria
- [ ] AC1 Private by default. Given A has measurements, a profile, a goal and a confirmed review, and A's switches are at their defaults, When B calls `GET /api/peer/body`, Then the answer is 200 with the body exactly `{"measurements":null,"training":null,"goals":null}` (`EMPTY_PEER_BODY`), byte-identical to the answer when A has no data. C and a person alone in a household get the same bytes in every case.
- [ ] AC2 Section gates. `measurements` is non-null iff A's Medidas is `trend` or `full`; `training` iff Treino is on; `goals` iff Objetivos is on. Each section depends only on its own switch; A's other five prefs (meal names, portions, plan, logs, supplements) never change a byte.
- [ ] AC3 Trend. Given Medidas = `trend`, Then `measurements` is `{ level: 'trend', trend: { weight, bodyFat, waist } }`, each a `Trend | null` read through `sdb.peer.trend`; the response holds no measured value, count or date other than the two Mondays.
- [ ] AC4 Full. Given Medidas = `full`, Then `measurements` is `{ level: 'full', entries: [{ date, weightKg, bodyFatPct, waistCm }] }`, newest first, at most `PEER_BODY_ENTRIES = 30`, missing values `null`; A with no entries gives `entries: []`. No trend is added at `full`.
- [ ] AC5 Training. Given Treino on, Then `training` is `{ daysPerWeek: 0–7 | null, sessions: [{ kind, minutes }] }` (≤ 3, `kind` in the 025b closed list, `minutes` an integer 10–240). No profile gives `{ daysPerWeek: null, sessions: [] }`. A stored session that fails those checks empties `sessions` (fail closed): B still gets 200, and the log line carries a code only.
- [ ] AC6 Goal. Given Objetivos on, Then `goals` is `{ goal: 'muscleGain' | 'recomposition' | 'performance' | 'maintenance' | null }`.
- [ ] AC7 Never, whatever the switches. With every switch of A on, B's response contains none of: `sportContext`, intensity, daily activity, sex, birth year, height, review snapshot or status, any estimate value (kcal, protein, BMR, method, basis, flag), composition values, `source`, ids, timestamps, entries beyond the 30 newest.
- [ ] AC8 Allowlist projection. `projectBodyForPeer` builds its output field by field from validated primitives (no spread, no `Object.assign`, no input object passed through); every key path of its output is in `PEER_BODY_KEYS`; every string is a closed-list id or an `IsoDate`, every number is within `ESTIMATE_BOUNDS`. A section whose facet is not in the `visible` set of the statement that read it is `null` even when the input holds data (defence in depth over the SQL gate).
- [ ] AC9 Revocation. Given A turns a switch off, When B next calls the route, Then that section is `null`. Nothing about A is cached or copied server-side; A's rows are not read at all while the switch is off (so they cannot cause an error for B).
- [ ] AC10 Id-free and read-only. The route takes no path, query or body input; a forged `personId` in query or headers changes nothing. Only `GET` exists. The response has no person id, name, row id or timestamp; `cache-control: no-store`; logs are route + status only (a log spy never sees a weight).
- [ ] AC11 Own routes stay own. With A's switches in any state, B's and C's `/api/me/measurements*`, `/api/me/estimate-profile` and `/api/me/estimates*` answers are byte-identical with and without A's data.
- [ ] AC12 MCP: no exposure. No tool, action, argument or digest field is added; `MCP_CAPABILITY_KEYS` still has no `peer`; B's `body` and `context` outputs (brief and full) are byte-identical with A's switches all on and all off. This is narrower than the switches, never wider (ADR-033). `docs/mcp-tools.md` is unchanged.
- [ ] Privacy: AC1–AC12, tested with two people in one household plus C, and a twin run.
- [ ] pt-PT copy / a11y: none in 025b2b (ids and numbers only). 025b2c: see below.
- [ ] Token budget: no MCP change; `token-budget.test.ts` is untouched and stays green.

### Decided for 025b2c (screen, not critical: it renders an already projected route)
- [ ] UI1 Entry point. Eu → Casa: under the other member's "Partilha contigo: …" line, a link "Ver o que {name} partilha contigo", shown only when their prefs (already in the household query, 012f) open Medidas, Treino or Objetivos. It opens `/eu/casa/partilhado`. Nothing of this appears on Hoje, Semana, Compras or in notifications (safety 8).
- [ ] UI2 Sections. Only the non-null sections render, in the order Medidas, Treino, Objetivo. Trend: one text line per metric. Full: a `<ul>` of dated entries with `<time>`. Training: the days line and a `<ul>` of sessions. No chart, colour, arrow or icon for direction, no comparison with B's own data, no score or target (safety 6–7). Read-only: no control changes anything.
- [ ] UI3 Freshness. The query has its own key (`['peer', 'body']`), `gcTime: 0`, refetches on mount and focus, and is never persisted. When a refetch fails or the device is offline, the screen shows the error or offline state, never the previous data.
- [ ] UI4 States. Loading, nothing shared (all three `null`, e.g. revoked meanwhile), error with "Tentar outra vez", offline. Errors use the shared tone pattern (icon + text, never colour alone).
- [ ] UI5 a11y. One `h1`, one `h2` per section, link and button targets ≥ 44 px, no horizontal scroll at 360 px, keyboard reachable, axe clean in every state; Design rules checklist in `docs/design-system.md`.
- **Copy** (`screens.household.shared.*` in `pt-PT.ts`; kind and goal labels reuse the existing Estimativas keys, values reuse the Medições `weightValue` / `bodyFatValue` / `waistValue` keys):

| Key | pt-PT |
|---|---|
| `link` | Ver o que {name} partilha contigo |
| `title` / `back` | Partilhado contigo / Casa |
| `intro` | O que {name} escolheu partilhar contigo. É só para leitura. |
| `measurements.title` | Medidas |
| `measurements.metric.weight` / `.bodyFat` / `.waist` | Peso / Gordura corporal / Cintura |
| `measurements.direction.up` / `.down` / `.stable` | subiu / desceu / manteve-se |
| `measurements.trendLine` | {metric}: {direction} entre a semana de {from} e a semana de {to}. |
| `measurements.trendNone` | {metric}: ainda sem semanas suficientes para comparar. |
| `measurements.trendNote` | Só a tendência, por semanas completas. Sem valores. |
| `measurements.fullNote` | As medições mais recentes, até 30. Só para consulta. |
| `measurements.empty` | Ainda sem medições registadas. |
| `training.title` | Treino |
| `training.daysNone` / `.daysOne` / `.daysMany` | Sem dias de treino indicados. / 1 dia de treino por semana / {count} dias de treino por semana |
| `training.typical` | Um dia de treino típico |
| `training.session` | {kind}, {minutes} min |
| `training.empty` | Ainda sem treino indicado. |
| `goals.title` / `goals.none` | Objetivo / Sem objetivo indicado |
| `nothing.title` / `nothing.body` | Nada partilhado de momento / {name} não está a partilhar medidas, treino nem objetivo contigo. |
| `loadFailed` / `retry` | Não foi possível mostrar o que está partilhado. Tenta outra vez. / Tentar outra vez |
| `offline` | Sem ligação. Liga-te à internet para ver o que está partilhado. |

## Design
- **Domain (pure)** `packages/domain/src/estimates/peer.ts` (the `plan-fit/peer.ts` pattern), exported from `estimates/index.ts`:
  - `PEER_BODY_ENTRIES = 30`; `PEER_BODY_KEYS` (the closed list of output key paths); `EMPTY_PEER_BODY` (frozen).
  - `PeerBodyView = { measurements: null | { level: 'trend'; trend: Record<'weight' | 'bodyFat' | 'waist', Trend | null> } | { level: 'full'; entries: PeerBodyEntry[] }; training: null | { daysPerWeek: number | null; sessions: { kind: SessionKind; minutes: number }[] }; goals: null | { goal: EstimateGoal | null } }`.
  - `projectBodyForPeer(input: PeerBodyInput): PeerBodyView` with `PeerBodyInput = { entries: { visible: readonly Facet[]; rows: readonly unknown[] } | null; trends: Record<'weight' | 'bodyFat' | 'waist', { shared: boolean; trend?: unknown }> | null; profile: { visible: readonly Facet[]; row: unknown } | null }`. Rules: `full` needs `measurements` in `entries.visible`; `trend` needs all three `shared === true` (and is used only when `full` is not); `training` / `goals` need their facet in `profile.visible`. Values are re-validated (`isIsoDate`, `ESTIMATE_BOUNDS`, closed lists); an invalid value is `null`, an entry with no valid value or date is dropped, an invalid session empties `sessions`. Never throws; input is not mutated.
- **Registry** `apps/app/server/db/scope.ts` (`PEER_CATEGORY`; `body_composition` stays `'self'` whenever 025b4a lands):
  - `body_measurement`: `category: 'measurements'`; facets `measuredOn`, `weightG`, `bodyFatPermille`, `waistMm` → `measurements`, everything else `self`; `series: { weight, bodyFat, waist }`, each `{ date: 'measuredOn', value: <column> }`, no `by`.
  - `estimate_profile`: `category: ['training', 'goals']`; facets `trainingDaysPerWeek`, `trainingDay` → `training`, `goal` → `goals`, everything else `self`.
- **Server** `apps/app/server/measurements/peer.ts`: `peerBody(sdb: Pick<ScopedDb, 'peer'>)`, typed so it cannot reach `own` or any trusted read. `peer.select('body_measurement', { orderBy: measuredOn desc, limit: 30 })`; only when that is `{ shared: false }`, the three `peer.trend` calls; `peer.select('estimate_profile', { limit: 1 })`. Rows are converted with the store's fixed-point arithmetic (exported from `store.ts`, not duplicated; never its throwing `fail` path, so a stored row of A cannot turn into a 500 for B), then `projectBodyForPeer`. Each statement is gated on its own; a switch changed between statements can only narrow the answer.
- **API** `apps/app/server/routes/peer.ts`: `peerRoutes({ requireScope })` mounted at `/peer` in `app.ts`; `GET /api/peer/body` → `PeerBodyView`, `no-store`. No other method, no input. A `ScopeViolation` is a 500 with a code-only log.
- **MCP**: none. **DB**: no migration.
- **UI (025b2c)**: `src/household/peer-api.ts` (fetch + strict parser that rebuilds the view from known keys), `src/screens/Partilhado.tsx`, a `tab('/eu/casa/partilhado', …)` in `router.tsx`, the link in `household/MemberList.tsx`, catalog keys above.

## Test plan
- **Property tests** (`estimates/peer.property.test.ts`; all 384 `SharingPrefs` values enumerated, inputs from fast-check, ≥ 200 runs each; a helper builds the input the server would build from `visibleFacets(B, A, prefs)`):
  - B1 allowlist: with rows stuffed with extra keys holding `§` strings and 7-digit numbers (composition, `source`, ids, sex, birth year, height, daily activity, intensity, review, `sportContext`, estimate fields), every output key path is in `PEER_BODY_KEYS` and `JSON.stringify(out)` holds no sentinel.
  - B2 gate iff: each section is non-null iff its facet is visible; the level follows Medidas exactly.
  - B3 unshared is byte-identical: with Medidas off, Treino off and Objetivos off, the output is `EMPTY_PEER_BODY` byte for byte for any input, including an unfiltered one (full rows passed with the real `visible`).
  - B4 non-interference: changing any of the other five prefs, or the data of another section, never changes a section's bytes; turning a switch off never adds a key or a value.
  - B5 closed values and totality: never throws on `fc.anything()`; deterministic; deep-frozen input unchanged; ≤ 30 entries, ≤ 3 sessions; strings and numbers as AC8.
- **Registry tests** (`db/peer.test.ts`): over the 12 combinations of Medidas × Treino × Objetivos, `peer.select` rows of both tables hold only the columns of visible facets; a `self` column in `where` / `orderBy` and an undeclared series are `invalid_query`; `body_measurement` at `trend` gives `{ shared: false }` from `select`.
- **Contract tests** (`routes/peer.contract.test.ts`, `seedHouseholds`: H1 = A, B; H2 = C):
  - The 12 combinations × {A with rich data, A with none}: exact JSON per AC1–AC6 for B; `EMPTY_PEER_BODY` for C in all 24; symmetric check with B as the subject.
  - Twin run: with A's three switches off, B's and C's `/api/peer/body` and `/api/me/*` bytes are identical with and without A's data (AC1, AC11).
  - AC7 regex over B's response with everything on; revocation on the next request (AC9); forged ids, methods, `no-store`, log spy (AC10); a person alone in a household; a corrupt stored `training_day` (AC5).
  - `measurements.contract.test.ts`: the "no peer view yet" test becomes "own routes stay own with every switch on".
- **MCP** (`mcp/mcp-privacy.test.ts`): AC12 twin run; capability key list unchanged.
- **UI + E2E (025b2c)**: component tests for every state and for UI3 (failed refetch shows no stale data); `e2e/casa-partilhado.spec.ts` at 360 px with two browser contexts: no link while A shares nothing → A picks "Só a tendência" → B sees trend lines and none of A's values → A turns on Valores, Treino, Objetivos → B sees the entries, sessions and goal → A turns all off → B reloads to "Nada partilhado de momento"; axe clean in each state.

## Out of scope
Estimates and review status for the other member; composition; the plan's own targets and structure (`plan_rules_version` needs its own projection); a peer surface for plan-fit kinds (`projectPlanFitForPeer` exists, no route yet); supplements and logs peer views; the 039a workout log; MCP `who: 'partner'`; a "see what the other person sees" preview for A; changes to the switches or their copy; the 044 audit.

## Risks / notes
- This is the first production use of `sdb.peer`. Reviewers check that no new trusted read of the other member's rows is added, that `peer.ts` holds only `Pick<ScopedDb, 'peer'>`, and that the projection has no spread.
- `trainingDay` is one jsonb column: its facet lets the whole array reach `peer.ts`, and the pure projection drops `intensity`. B1 covers it.
- Inference that remains: a `null` trend shows that A has fewer than two weeks of that metric; entry dates at `full` show weigh-in days (the switch says "com datas"); B already sees which switches are on (012f).
- The switch descriptions (012f) name more than this view serves ("altura, sexo e ano de nascimento" under Valores, "intervalos estimados" under Objetivos). They stay as the category's ceiling; nothing beyond the allowlist is served. Owner question 3.
- 012b's consumer contract classified `basis` fields and sex / birth year / height as `measurements` and estimates as `goals`; this spec is stricter on both (ADR-099's finding came later).
- Fixtures are synthetic. Never read `data/`.

## Owner questions (defaults applied unless the owner objects)
1. Should the other person ever see your estimated energy and protein ranges, or the "revisto pela nutricionista" label? They reveal your weight to within a few kg even with Medidas off. **Default: never.**
2. With Medidas on "Valores", how much history? **Default: the 30 most recent entries with dates** (not the whole history, not only the latest).
3. Height, sex and birth year: the switch text says "Valores" shares them, but they are only useful for estimates. **Default: not shown; switch text left as is for now.**
4. Free-text "Desporto ou contexto", training intensity and daily activity. **Default: never shown** (Treino shows days per week, session type and minutes).
5. Imported body-composition values (fat mass, muscle mass, visceral fat, the scale's BMR). **Default: never shown, at any Medidas level.**
6. Should the other person's Claude see any of this? **Default: no, app only.**
7. Where: a link under the other person's name in Eu → Casa that opens a read-only screen; nothing on Hoje or Semana. **Default: yes.**

## Decision record
ADR-112 in `docs/decisions.md` (proposed; owner approval pending).
