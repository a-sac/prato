---
id: 024
slug: seed-real-plan
milestone: M2
critical: true         # first real health data in production; privacy boundary between members; plan authority (safety 2, 10–12)
deps: [023]            # and through it 022 (plan_rules save_draft + importar-plano), 013b (/mcp), 013a, 011b, 012
blocked_on: ""
---

# 024 — Bring the owner's real plan into production as a draft (via "importar plano")

## Goal
Prato is only useful once the owner's real dietitian plan is in production. The backlog row assumed a one-off local script that reads `data/plan` and posts to the API. This spec replaces that script with the product's own path (PRD scenario 2). The owner attaches the PDF in **their own** claude.ai, runs `importar-plano`, and 022's `plan_rules.save_draft` stores a **draft**. The owner then reviews it, fixes it and activates it in 023. No script runs, no credentials sit on disk, and no agent sees the plan. The work in this repo is a rehearsal with a synthetic plan, a missing piece if 023 lacks it (discarding a draft), and the owner's runbook. The seeding itself is an owner action, checked off without sharing any plan content.

## Route decision (a vs b)
| | (a) Owner's claude.ai + MCP `importar-plano` (recommended) | (b) Local script with the owner's session |
|---|---|---|
| Credentials | OAuth token held by claude.ai, scoped to the owner, revocable in 013c. Nothing on disk | Owner password or session cookie in a local process, shell history or env. Bypasses 013's OAuth |
| Code | Already built and tested (022/023). Nothing new touches prod | Uncommitted, so unreviewed and untested, yet it writes to prod (breaks the PR/CI rule) |
| PDF → PlanRules | Claude reads the PDF, including scans via vision | Unsolved: someone still has to turn the PDF into JSON, by hand or with Claude anyway |
| Authority | Draft only (020 AC9/10, 022 "MCP cannot activate"). A bad parse is just a bad draft | Same, but only if the script uses the same endpoint |
| Third parties | The PDF goes to the owner's own Claude account, which is already the product design (ADR-001) | None, if the JSON is hand-written |
| Leak risk | No file next to the repo; agents never involved | The script or JSON lives near the repo and could be committed or logged by mistake |

**Decision: (a).** If parsing is poor, the fallbacks go in this order: (a2) re-import with page photos or screenshots (022 accepts several images); (a3) correct the draft in 023's structured editor; (a4) type the plan in 023's editor. **(b) is not built.** If (a)–(a4) all fail, the agent opens a new item 024a with its own critical spec. 024a must sign in interactively (password prompted, never stored, signed out at the end), post to the same draft endpoint as 023's editor, never touch DB credentials, and keep the script outside the repo.

## Acceptance criteria
- [ ] AC1 Rehearsal, import. Given a synthetic plan at the 020 caps (20 groups, 12 slots, 40 rules, max-length strings with a `§` marker) and user A's test token, When `plan_rules.save_draft` (source `pdf`) is called through 013b's in-memory MCP client, Then the brief response is ≤ 800 tokens, A has exactly one draft and no active version, and A's 023 API shows the draft and its validation issues.
- [ ] AC2 Rehearsal, invalid parse. Given the same plan with three injected faults (`outOfBounds`, `unknownGroup`, `tooLong`), When saved, Then nothing is stored. The brief response lists each `code` + `path` and no plan text (no `§`), and the owner can fix the faults in 023 and save a valid draft.
- [ ] AC3 Draft only. In AC1–AC2, the MCP path never yields `status: 'active'`. Only A's 023 "Ativar" does. A second import overwrites the open draft (ADR-022) and never touches the active version.
- [ ] AC4 Rollback, before activation. Given A has a draft, When A taps "Descartar rascunho" and confirms, Then the draft is deleted, any active version is unchanged, and a later `save_draft` creates a new draft. Discarding when there is no draft, or using a `draftId` that belongs to B, returns 404 `{ code: "DRAFT_NOT_FOUND" }`; both cases give a byte-identical body and change nothing.
- [ ] AC5 Rollback, after activation (forward only). Given the first activation was wrong, When A imports or edits a corrected draft and activates it, Then the wrong version becomes `superseded`. There is no deactivate and no delete of active or superseded versions (020 AC11). Full deletion of one's own data is safety 13's later item.
- [ ] Privacy:
  - With B's session or B's MCP token, every plan read (023 API, `plan_rules.get`, the `context` digest's `plan`) returns no data about A's draft or active plan: no counts, versions or issue codes. A forged `personId` in arguments or headers changes nothing.
  - A logger spy across AC1–AC4 shows no `§` marker, plan string, numeric target, token or id. Lines have the 013b shape only.
  - The `importar-plano` prompt tells Claude to leave out patient and dietitian names, contacts, dates of birth and body measurements (measurements belong to 025b). If 022 already ships this instruction, the test just asserts it is there.
  - Nothing from `data/` reaches the repo, issues, PRs or logs. The existing CI `data/` tracking check and gitleaks stay green.
- [ ] pt-PT copy / a11y (only if 023 lacks discard): catalog keys `planReview.discard.{action,title,body,confirm,cancel,done}`:
  - action: "Descartar rascunho"
  - title: "Descartar este rascunho?"
  - body: "O plano ativo não muda."
  - confirm: "Descartar"
  - cancel: "Cancelar"
  - done: "Rascunho descartado"

  The confirmation is an `alertdialog`. Focus moves into it and returns to the trigger. Targets are ≥ 44px, it works at 360px, and axe is clean. Neutral tone (safety 6).
- [ ] Token budget: no new tool or action, so the tool definitions are byte-identical. AC1/AC2 brief responses are ≤ 800 tokens and are added as live token-budget sources.
- [ ] Owner seeding (manual, ticked in a `needs-you` issue; no content): the runbook steps are done, the draft is visible in 023, it has 0 errors (warnings reviewed), it was activated, and the partner check passed.

## Design
- **Domain (pure), only if 020/023 lack it**: `discardDraft(history, personId, draftId): Result<{ history; removed: PlanRulesVersion }, 'notFound' | 'notDraft' | 'personMismatch'>` in `packages/domain/src/plan-rules/versions.ts`. It never removes `active` or `superseded` versions. The route maps every error to AC4's uniform 404.
- **API**: `DELETE /api/plan-rules/draft/:id`, following 023's router, with `requireScope` + `scopedDb` (012) and the origin guard (011a). It deletes only the caller's `status = 'draft'` row and returns 204. No other route changes.
- **MCP**: no contract change. A prompt text check only (Privacy, third bullet).
- **DB**: no migration (a row delete through the app, not a schema change).
- **UI (only if needed)**: a discard button plus the confirmation dialog on 023's review screen, with copy as above.
- **Runbook** (`docs/RUNBOOK.md`, "Import the real plan (024)"), the owner's steps:
  1. Preconditions: the M2 `develop → main` merge with 022/023 is in production. Your claude.ai connector is linked as you (Eu → Claude). In the Neon console, `preview/develop` was created before today, so it holds no plan (see Proposed ADR, item 3).
  2. In claude.ai, open a new chat, attach the plan PDF and pick the `importar-plano` prompt. If prompts are not offered, write "Importa este plano para o Prato como rascunho". Your claude.ai privacy settings apply to the PDF.
  3. In Prato → Plano → Rever rascunho, fix every error in the editor. Shorten or split long notes rather than asking for bigger limits. Check that no names, contacts or measurements were copied. Then compare against the PDF slot by slot.
  4. If the parse is poor, use fallback a2, then a3/a4. Use "Descartar rascunho" to start over.
  5. Activate. Set "em vigor desde" to the date of the dietitian appointment, or leave the default (today).
  6. Partner check: with the partner's own session and Claude, nothing about the plan shows up.
  7. Tick the boxes in the issue. If a valid real plan trips a bound, post only the issue `code` and `path`, never values or text. The agent then proposes a `PLAN_BOUNDS` ADR change (020), never a bypass.
- **Agents may**: write this spec, the rehearsal tests, discard (if needed) and the runbook; open the checklist issue; propose a bounds ADR from a code + path.
- **Agents may not**: read `data/` (including the PDF or the onboarding notes), ask for plan content, screenshots or values in issues, PRs or chat, hold or request prod DB credentials or owner passwords, call production `/mcp` or `/api`, or write a seed script.
- **Files**: `apps/app/server/plan-rules/seed-rehearsal.contract.test.ts` (next to 022's code), `apps/app/server/mcp/__tests__/budget-sources.ts`, `docs/RUNBOOK.md`. If discard is missing: `versions.ts` (+ test), 023's route, the review screen, `apps/app/src/i18n/pt-PT.ts`, one e2e. Also `docs/{backlog,progress,decisions}.md`. About 120 lines without discard, about 320 with it.

## Test plan
- **Property** (if discard is added; fast-check, seeded, ≥ 200 runs): extend 020's P6 lifecycle with `discard` ops over two person ids. After any sequence there is ≤ 1 active and ≤ 1 draft per person, `discard` never changes an active or superseded version, and any op on B's `draftId` leaves the history deep-equal.
- **Contract** (pglite + in-memory MCP client, users A/B in H1 and C in H2): AC1–AC5 and the privacy bullets, including B's and C's views after each step, the forged-`personId` checks, the logger spy, the uniform 404, and the origin guard on `DELETE`.
- **E2E** (if discard is added): import a synthetic draft through the API, then on the review screen discard → confirm → empty state, with focus returning to the trigger. Axe clean at 360px. B's context shows no draft.
- **Manual (owner, production)**: the runbook checklist. CI never touches production.

## Out of scope
- A seed script or admin import endpoint (fallback b → 024a only if needed).
- Onboarding notes, measurements and estimated targets (025b, 028).
- Derived targets (025a). The partner's own plan, which later uses the same path.
- Deleting active or superseded versions (safety 13 export/deletion item).

## Risks / notes
- The parse quality of a real PDF is unknown. The fallbacks plus the 023 editor cover it, and the authority boundary means a bad parse can never become active by itself.
- A long PDF could push a single `save_draft` argument towards 013b's 256 KB body limit. The 020 caps keep the content well under that; the rehearsal asserts the size at the caps.
- The owner ticks the issue boxes; the agent marks 024 `done` only after that.

## Proposed ADR (planner defaults; owner approves with this critical spec)
**ADR-0xx: The real plan enters production only through the product import path.**
1. 024 uses route (a): the owner's claude.ai `importar-plano` → `save_draft` draft → 023 review → owner activation. The backlog's "one-off local script" is superseded. A script (b) needs its own critical spec, 024a, with interactive sign-in, the same draft endpoint and no DB credentials.
2. Agents never read `data/` and never handle real plan content, credentials or production calls. The owner reports only issue codes and paths.
3. ADR-018 item 3 (preview branches copy production data), revisited as that ADR required: accepted for now. `preview/develop` predates the real data and must not be reset from production. If it is ever recreated, the copy stays behind the same owner-only Neon/Vercel access and Deployment Protection. Revisit when the Neon Vercel integration offers schema-only branches, or with 066 (RLS).
4. Rollback before activation means discarding the draft. After activation it is forward only (a corrected draft, then activate).

## Owner decisions (2026-11-30, issue #35)
- **Q1–Q5:** defaults.
- **Owner note:** later, importing or updating newer plan versions should also work **in the app** (upload the new PDF or photos → draft → review → activate), not only through Claude. This ties to plan-file storage (ADR-037, v1.5). In-app import uses the same strict parser and validator, and the same "draft only, owner activates" rule.
