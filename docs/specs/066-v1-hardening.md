---
id: 066
slug: v1-hardening
milestone: M6
critical: true         # 066d: export reads every person table and the household under the caller's scope (privacy boundary between members). 066e: irreversible account deletion (auth rows, all of one person's health data, household roles and week plans in one transaction). 066a–c, 066f, 066h, 066i are not critical (tests, docs, perf); 066g is blocked
deps: [M1, M2, M3, M4, M5, M6]   # 066a: 013b, 015b, 022b, 023, 025d, 025h, 050c · 066b: 033, 035, 036, 042, 043 · 066c: 037, 051, 062, 063, 064 · 066d: 015b, 050b, 028b, 025b4 · 066e: 066d · 066f: – · 066g: 066f + owner · 066h: – · 066i: 066h
blocked_on: ""         # whole item unblocked; 066g alone is blocked_on "automated off-site backups need spend or a new secret (owner Q1)"
---

# 066 — v1 hardening: acceptance e2e, export/delete my data, backups, perf pass

About 4,000 changed lines, split in nine on `feat/066a-…` … `feat/066i-…`:

| part | scope | ~lines | critical | blocked_on |
|---|---|---|---|---|
| 066a | e2e MCP client helper + scenarios S1, S2, S9 | 550 | no | "" |
| 066b | scenarios S3, S4, S5 | 500 | no | "" |
| 066c | scenarios S6, S7, S8 | 500 | no | "" (waits on deps) |
| 066d | export: registries, `GET /api/me/export`, Eu → Conta "Os teus dados" | 550 | **yes** | "" |
| 066e | account deletion: one transaction, `POST /api/me/account/delete`, Apagar conta screen | 600 | **yes** | "" |
| 066f | backups runbook, release snapshot step, `restore-check` script | 250 | no | "" |
| 066g | automated off-site backups | ? | no | owner Q1 |
| 066h | perf: lazy routes + content, app bundle budget test | 450 | no | "" |
| 066i | perf: LCP e2e, query budgets, `Server-Timing` + api log line | 450 | no | "" |

Order: d → e; h → i; a → b → c as their deps land; f any time. After a–f, h, i are done the loop opens the "v1 ready to test" issue (manual checklist: S9 "planear semana" in ≤ 6 turns on a real Claude, S1/S2 on production claude.ai).

## Goal
Prove the nine PRD §5 scenarios end to end, give each person their own data export and full account deletion (safety 13), make sure a bad migration or mistaken delete is recoverable, and keep the app fast on a mid phone, before the owner tests v1.

## Acceptance criteria
**Scenarios (066a–c).** Each in `apps/app/e2e/acceptance/sN-*.spec.ts`, synthetic users and content only, Chromium + WebKit unless noted, axe on every screen touched. Existing coverage is kept; the new spec composes it.
- [ ] S1 (have: harness `/api/me`, casa B no email, autorizar, ligar-claude, rotina sick mode, suplementos/plano "B sees nothing", unit `mcp-privacy.test.ts`; add): A and B each connect through real OAuth (`e2e/mcp.ts`: DCR test client, `/autorizar` consent, PKCE token exchange, JSON-RPC `tools/call`). With A's switches off, every B tool response (`context`, `plan`, `plan_rules`, `body`, `log`) and every B screen holds none of A's sentinels (`§A-…` strings planted in A's plan, supplements, logs, measurements); after A turns `goals` on, B's `plan_rules`/`body` digests show only that category; after A turns it off, the next call hides it.
- [ ] S2 (have: plano.spec activate/discard on a seeded draft; add): A's Claude saves a synthetic plan with `plan_rules save_draft` → A reviews the diff in Plano → activates → edits one slot → a new version exists and Semana/Hoje flag the meals that no longer fit (025d), B sees none of it.
- [ ] S3 (partially met, new recipes with steps wait on 028: #184; have: semana.spec generate + approve; add): seeded 12 known recipes + bank → "Gerar semana": ≥ 70% of shared cells are known recipes, 1–3 new recipes with steps, a shared dinner shows different portions for A and B, a lunch-box day shows "Marmita", the plan-fit/compliance badge is shown to A and absent for B.
- [ ] S4 (partially met: `plan`/`shopping` tool path and Compras list diff wait on 035c/d, 043, 042c: #185, #189; add): A's Claude sets Thursday dinner out (attendance) and asks for a quick Friday through the tool actions in `docs/mcp-tools.md` (`context`, `plan`, `shopping`); Semana shows both changes and Compras shows the list diff.
- [ ] S5 (partially met: generated list with meal item and recurring milk waits on 042c: #189; have: compras.spec tick sync + offline; add): the generated list holds a meal item, "Detergente" (quick-add) and recurring milk; B ticks, A sees it within 5 s (`expect.poll`, 5,000 ms from B's 200); offline tick syncs on reconnect.
- [ ] S6 (add, after 062–064): in-app import of a synthetic digital receipt PDF (no `/mcp` request recorded) + one `prices` "atualizar preços" call → Compras shows three store totals with confidence and a split suggestion.
- [ ] S7 (have: semana-swap; add, after 037): "Ajustar" → "Outra coisa" shows 3 alternatives with no `/mcp` request; picking one updates Semana and Compras with a diff and "Desfazer" restores both; swapping tonight's dinner with tomorrow's lunch does the same.
- [ ] S8 (add, after 051): harness seeds 14 days of A's logs of one synthetic snack (injected clock) → next "Gerar semana" places it as an anchor in A's personal slots.
- [ ] S9 (have: token-budget test; add): "Gerar semana", Compras and logging by B produce zero `/mcp` requests (Playwright route counter) and B's `GET /api/me/mcp-usage` stays empty; the token-budget test stays green.

**Export (066d, critical).**
- [ ] E1 Given a signed-in person (with or without household), When `GET /api/me/export`, Then 200 `application/json`, `Content-Disposition: attachment; filename="prato-dados-<Lisbon date>.json"`, `no-store`, body `{ format: 'prato-export', version: 1, exportedAt, account, person, own, household }`: `account` = name, email, createdAt, sessions `{ createdAt, expiresAt, userAgent, ipAddress, current }`, Claude connections (013c list shape); `person` = own row projection (displayName, role, sharing, portionScale, eatsLeftovers) or `null`; `own` = every `PERSON_TABLES` table's rows through `sdb.own`, `person_id` dropped; `household` = name, `members()` (names and roles only) and every `SHARED_TABLES` table, `household_id` dropped, or `null`.
- [ ] E2 Registries are exhaustive by type: `EXPORT_PERSON: Record<PersonTableName, { omit }>`, `EXPORT_SHARED: Record<SharedTableName, 'rows' | 'view'>`, `EXPORT_USER: Record<UserTableName, …>`; a new table fails typecheck until classified (015b `mcp_usage`, 050b `meal_log`/`leftover`, 028 `food_prefs`, 025b4 `body_composition` included). `week_plan` and `household_context` are `'view'`: exported only through the per-viewer projections the GET routes use (`weekViewFor`, context read), never raw jsonb (raw week docs hold the other member's portions and individual meal names, ADR-067).
- [ ] E3 Never exported: password hashes, session/refresh/access tokens, JWKS, invite token hashes and invitee emails, `user_id`, the other member's email, `system` tables. `shopping_list.source_stamp` is omitted (042c review, ADR-121 amendment): it is a deterministic hash of week row revs with no secret, so it must never leave the server.
- [ ] E4 Privacy (twin run, H1 = A, B; H2 = C): varying B's person rows and B's private week parts leaves A's export byte-identical (fixed clock); none of B's `§B-…` sentinels or B's email appear in A's export **even with every B switch on** (peer-shared views are permissions, not A's data; owner Q3); C's export holds only H2 data. No ids from the client are read.
- [ ] E5 A body over 4,000,000 bytes → 413 `{ code: 'EXPORT_TOO_LARGE' }` (Vercel's 4.5 MB response cap). Not available over MCP: tools/list unchanged (drift test), no token-budget impact.
- [ ] E6 UI: Eu → Conta gains "Os teus dados" with "Descarregar os meus dados" (fetch → Blob → `<a download>`), pending/ok/failed/offline states in `role="status"`/alert, and a link "Apagar conta" to `/eu/conta/apagar`.

**Delete (066e, critical: irreversible).**
- [ ] D1 `POST /api/me/account/delete { password, confirm }` (same-origin guard, 4 KiB cap, `no-store`): `confirm` trimmed and upper-cased (pt-PT) must equal `APAGAR` else 400 `INVALID_CONFIRMATION`; the password is checked with Better Auth's configured hasher against the caller's `credential` account in `server/auth/` (no new hasher) else 403 `INVALID_PASSWORD`; 5 attempts / 60 s per IP in `auth_rate_limit` (sign-in rule) else 429 `TOO_MANY_REQUESTS` + `X-Retry-After`. Body ids are ignored.
- [ ] D2 One transaction in `server/db/account.ts`, household row locked first (ADR-054 order): delete the caller's `person` (all person tables cascade), `household_invite` rows with `email` = caller's email or accepted by them, then: **other member remains** → household and its recipes, products, list, stores, prices, leftovers stay; the household's `week_plan` rows are deleted (stored weeks name the leaver and would fail `loadWeekDoc`; regenerate, owner Q2); `household_context` is rewritten through `sanitizeHouseholdContext` (CAS `rev + 1`); a leaving `owner` makes the other member `owner`. **No member remains** → the household and every household row are deleted. Finally `auth_user` (sessions, accounts, `oauth_consent`, `oauth_refresh_token` cascade). Any failure rolls back everything (500, nothing deleted).
- [ ] D3 Given the transaction commits, Then the response is 200 `{ deleted: true }` expiring the session cookie; the deleted person's next `/api/*` call is 401 and next `/mcp` call with a still-unexpired JWT is 401 (grant check); a DB-wide scan (every table cast to text) finds no trace of their person id, user id, email or display name.
- [ ] D4 Both members deleting at once: exactly one sees "other member remains", the second deletes the household; no orphan rows (race test).
- [ ] D5 UI `/eu/conta/apagar`: what is deleted, what stays (variant for last member), "Descarregar os meus dados" first, password field, typed confirmation, destructive submit; on success the sign-out wipe runs (`useSignOut` internals extracted to `endSession`: Query cache, router cache, offline queue, invite token) and Entrar shows "A tua conta foi apagada." Offline: submit disabled with notice.
- [ ] Safety/pt-PT/a11y (d, e): strings below in `pt-PT.ts`; neutral tone; error text clearly an error (tone + icon + text, never colour alone); 44px, 360px at 200% text, axe light/dark; focus moves to the first invalid field; the destructive button uses the danger tone per design-system.

**Backups (066f).** RUNBOOK "Backups and restore": Neon Free restore window is 6 h (instant restore / time travel; owner checks it in the console); owner takes Neon's one manual snapshot before every `develop → main` merge that carries a migration (release checklist line); owner-run weekly `pg_dump --format=custom` from their own machine with their own connection string, encrypted to the owner's key, last 4 kept (≤ 30 days, matching the delete copy); restore drill into a new Neon branch or local Postgres, then `pnpm --filter @prato/app restore-check --url <local>` asserts the migration journal matches and every `TABLE_SCOPE` table exists. No secret in the repo, GitHub or CI; agents never run it.

**Perf (066h, 066i).** Baseline measured on develop `01f5555`: entry JS 840 kB / 250 kB gzip, CSS 6.2 kB gzip.
- [ ] P1 Budgets (`apps/app/src/perf/bundle-budget.test.ts`, real `vite build`, `write: false`, gzip sizes): entry JS ≤ 170 kB gzip; JS to first render `/hoje` (entry + its static imports) ≤ 200 kB; any lazy route chunk ≤ 40 kB excluding shared vendor chunks; CSS ≤ 10 kB. If route splitting plus lazy content JSON cannot reach 170 kB, the PR sets the budget to measured + 2 kB with an ADR (ADR-096 pattern). The 041d/026h budgets stay.
- [ ] P2 LCP (`e2e/perf/lcp.spec.ts`, own Playwright project, Chromium only, `workers: 1`, `retries: 0`, run as a separate step after the e2e suite): 360×800, CDP 4× CPU, 150 ms RTT / 1.6 Mbps (Lighthouse mobile), fresh context (no SW cache); median of 5 loads of `/entrar` and signed-in `/hoje` ≤ 2.5 s (PerformanceObserver `largest-contentful-paint`); values printed as a CI notice.
- [ ] P3 API: query-count budgets per main route (`server/perf/query-budget.test.ts`, counting `Db` wrapper on PGlite) set to today's counts as a ratchet: `GET /api/me`, `/api/weeks/:start`, Hoje day view, `/api/shopping`, `POST /api/shopping/ops`, MCP `context`; a property test shows the count is independent of row volume (1 vs 50 items/recipes/weeks: no N+1). Production target p95 ≤ 500 ms warm, read by the owner from the new content-free `{"evt":"api","route":<pattern>,"status","ms"}` log line and `Server-Timing: app;dur=<ms>`; no PR gate on wall-clock API time.

## Design
- Domain (pure): `packages/domain/src/account/` — `normaliseConfirm(text)`, `CONFIRM_WORD = 'APAGAR'`, `departure(members, leaverId)` → `{ kind: 'lastMember' } | { kind: 'remains', promote: PersonId | null }`, `exportFileName(isoDate)`; property tests. Reuses `sanitizeHouseholdContext`, `weekViewFor`, `localIsoDate`.
- API: `server/routes/account.ts` (`GET /api/me/export`, `POST /api/me/account/delete`) on `requireSession` with an optional scope; capabilities `account.export`/`account.delete` bound in `app.ts` from `server/db/account.ts` and `server/auth/verify-password.ts` (import boundary kept). Person rows via `scopedDb(scope).own`; household via `sdb.shared` + existing viewer projections.
- DB: **no migration** (person tables already cascade; `person.user_id` RESTRICT is satisfied by deleting `person` first).
- UI: `src/me/DataSection.tsx` (Conta), `src/screens/ApagarConta.tsx` (lazy route `/eu/conta/apagar`), `src/auth/end-session.ts`; harness adds synthetic users H/I (one household) and J (alone) so A/B stay untouched.
- Perf: `lazyRouteComponent` for every screen except the four tabs and Entrar; content JSON (bank, seasonal, grocery, products) behind dynamic imports.

pt-PT (`screens.me.data` / `screens.me.deleteAccount` / `screens.signIn.accountDeleted`):
```
title 'Os teus dados' · intro 'Podes descarregar uma cópia dos teus dados ou apagar a tua conta.'
export 'Descarregar os meus dados' · exporting 'A preparar o ficheiro…' · exported 'Ficheiro descarregado.'
exportHint 'Um ficheiro JSON com os teus dados e os dados da casa que vês na app. Não inclui os dados privados da outra pessoa.'
exportFailed 'Não foi possível preparar o ficheiro. Tenta outra vez.' · exportOffline 'Precisas de ligação para descarregar os teus dados.'
exportTooLarge 'Os teus dados não cabem num só ficheiro. Fala com quem gere o Prato.' · deleteLink 'Apagar conta'
del.title 'Apagar conta' · del.lead 'Isto apaga a tua conta e os teus dados para sempre. Não pode ser desfeito.'
del.removedTitle 'O que é apagado' · del.removed ['O teu plano alimentar, objetivos e estimativas', 'Medidas, suplementos e registos de refeições', 'As tuas preferências e o teu dia a dia privado', 'As ligações ao Claude e todas as sessões abertas']
del.keptTitle 'O que fica para a outra pessoa' · del.kept ['A casa, as receitas, a lista de compras, as lojas e os preços', 'Os planos das semanas são apagados e têm de ser gerados de novo.']
del.promote 'A outra pessoa passa a gerir a casa.' · del.lastMember 'És a única pessoa na casa, por isso a casa e tudo o que está nela também são apagados.'
del.exportFirst 'Antes de apagar, podes descarregar os teus dados.' · del.backups 'Cópias de segurança com estes dados desaparecem em até 30 dias.'
del.password 'Palavra-passe' · del.confirmLabel 'Para confirmar, escreve APAGAR' · del.submit 'Apagar conta para sempre' · del.pending 'A apagar conta…' · del.cancel 'Cancelar'
del.wrongPassword 'Palavra-passe incorreta.' · del.confirmMismatch 'Escreve APAGAR para confirmar.' · del.tooMany 'Demasiadas tentativas. Espera um minuto e tenta outra vez.'
del.failed 'Não foi possível apagar a conta. Nada foi apagado. Tenta outra vez.' · del.offline 'Precisas de ligação para apagar a conta.'
signIn.accountDeleted 'A tua conta foi apagada.'
```

## Test plan
- Property: `normaliseConfirm` (only `apagar` in any case/spacing passes); `departure` total over 1–2 members × roles; export twin run (E4) and the delete DB-wide scan (D3) as fast-check over seeded person rows; query count independent of volume (P3).
- Contract: export shape, headers, 413, registry exhaustiveness (every `PERSON_TABLES`/`SHARED_TABLES` key present), secrets absent; delete 400/403/429/401/500-rollback (fault injection after the person delete), owner promotion, last member, D4 race, JWT 401 after delete; route coverage and origin guard.
- E2E: S1–S9; export download (Chromium `download` event, JSON parses, no B sentinel); H deletes with I remaining (I sees one member, becomes owner, Semana asks to generate); J deletes as last member; wrong password and mismatch states; axe; LCP project.

## Out of scope
Owner removing the other member (Later, ADR-031); import of an export; per-section exports; deleting single history entries beyond existing screens; Postgres RLS (stays off in v1, proposed ADR); allowlist edits (owner removes the email in Vercel env, RUNBOOK); automated backups (066g).

## Risks / notes
- The deleted person's email stays in `ALLOWED_EMAILS`, so they can sign up again into an empty account; RUNBOOK tells the owner to remove it.
- The owner, as operator, can read the database and their own dumps, including the partner's private data; this is outside the member privacy model and is stated in the RUNBOOK (owner Q4).
- LCP on shared CI runners varies; the hard regression net is P1's byte budget, P2 is median-of-5, serial and Chromium-only. If P2 fails twice in 20 develop runs without a code cause, it moves to a non-blocking notice by ADR.
- iOS standalone PWAs open the download in the share sheet; acceptable.

## Owner questions
- **Q1 (blocks 066g only)**: automated off-site backups. (A) manual owner dumps + Neon 6 h window, 0 € (**default now**); (B) Neon paid plan: up to 7-day restore and scheduled snapshots (monthly spend); (C) nightly GitHub Actions `pg_dump` with a read-only Neon role secret, encrypted (reverses ADR-023's "GitHub never holds DB credentials"; ciphertext in a public repo's artifacts); (D) Vercel Cron + private blob storage (new service and secret). Recommendation: A for v1, B if Prato is offered to other households (ADR-018).
- Q2 (default, approval of 066e): when a member leaves, the household's week plans are deleted rather than rewritten to drop the member.
- Q3 (default, approval of 066d): what the other member shared with you is not in your export.
- Q4 (default): password + typed "APAGAR" for deletion; export needs only the session.

## Decision record
ADR-113 in `docs/decisions.md` (066d/066e critical: owner approval pending; 066g blocked on the backup choice).
