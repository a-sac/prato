---
id: 020a
slug: plan-rules-versioning
milestone: M2
critical: true         # plan authority (safety 2), privacy boundary between members, text persisted as-is
deps: [020]
blocked_on: ""
---

# 020a — Domain: PlanRules versioning + plain-text rule for plan free text

## Goal
Spec 020 (owner-approved, issue #7 → ADR-022) was split by its own size rule: PR #28 lands the model, validator and tolerance; this item lands the rest. (1) The pure version lifecycle, exactly 020's AC9–AC11, the versions half of its Privacy criterion and property test P6: Prato only ever saves **drafts**, and only an explicit activation turns a person's draft into their active plan (safety 2). (2) A verified security finding from PR #28's review: `validatePlanRules` lets control, format, bidi and NUL characters through in plan free text, although `ok: true` is documented as "safe to persist as-is". Such text breaks `jsonb` storage (NUL, lone surrogates) and can spoof digest lines shown to the user or to Claude (safety 11). The fix is the plain-text rule 029a already uses for labels, kept in one shared place. Nothing 020 or ADR-022 decided is reopened. No DB, API, MCP or UI.

## Acceptance criteria
`P`, `Q` are two person ids; "own" means versions with `personId === P`.
- [ ] AC1 Drafts only (020 AC9). Given P's history and valid content, When `saveDraft(history, P, { id, content, source, at })` runs, Then:
  - with no open draft it appends `{ id, personId: P, version: max(own versions) + 1 (1 if none), status: 'draft', basedOn: activeVersion?.version ?? null, source, effectiveFrom: null, createdAt: at, updatedAt: at, activatedAt: null, content }`;
  - with an open draft it replaces only that draft's `content`, `source` and `updatedAt` (id, `version`, `basedOn`, `createdAt` kept; `input.id` is ignored);
  - `changed` is exactly `[thatDraft]`, and every `active`/`superseded` version in `value.history` is the same object as in the input.
- [ ] AC2 saveDraft rejections. Content with any validator error → `{ ok: false, error: 'invalid', issues }` (the validator's `errors`; warnings never block). When creating, an `id` already used by an own version → `duplicateId`. `content` is typed `PlanRulesContent` but validated as `unknown`: a malformed value is `invalid`, never a throw.
- [ ] AC3 Explicit activation (020 AC10). Given P's valid open draft `d`, When `activateDraft(history, P, { draftId: d.id, effectiveFrom, at })` runs, Then `d` becomes `{ ...d, status: 'active', effectiveFrom, activatedAt: at, updatedAt: at }`, P's previous active (if any) becomes `{ ...prev, status: 'superseded', updatedAt: at }`, and `content` of both is the same object as before. `changed` is `[superseded?, activated]`, in that order: it is the safe write order for 022a's "one active per person" unique index.
- [ ] AC4 Activation failures, first match wins: `corruptHistory` (AC7) → `draftId` is no own version: `personMismatch` if another person's version has that id, else `notFound` → `notDraft` (own version is active/superseded) → `badDate` (`!isIsoDate(effectiveFrom)`, e.g. `2026-02-30`) → `invalid` with `issues` (draft content revalidated with today's validator) → `effectiveFromBeforeActive` (earlier than the current active's `effectiveFrom`; equal is allowed; any real date is allowed for a first activation).
- [ ] AC5 Only path to `active`. `activateDraft` is the only export that returns a version with `status: 'active'` that was not already active in its input. `versions.ts` exports exactly `VERSION_ERRORS`, `activeVersion`, `saveDraft`, `activateDraft` (plus types); a test pins this export list.
- [ ] AC6 Immutability (020 AC11). No export mutates its input: deep-frozen `history`, `input` and `content` never throw, and inputs deep-equal their pre-call snapshot. Every failure returns only `{ ok: false, error, issues? }` (no `history`, no `changed`). There is no update path for non-draft versions: after activation a version's `id`, `personId`, `version`, `basedOn`, `source`, `createdAt`, `effectiveFrom`, `activatedAt` and `content` never change; only `status` (active → superseded) and `updatedAt` do, and only through `activateDraft`. Editing an active plan is `saveDraft` (a new draft with `basedOn` = that version).
- [ ] AC7 Malformed history fails closed. Both mutators return `corruptHistory` when P's own versions contain more than one `active`, more than one `draft`, a repeated `version` number, a repeated `id`, or an `active` with `effectiveFrom: null`. `activeVersion(history, P)` returns P's single active version, or `null` when P has none or more than one (it never picks one arbitrarily).
- [ ] AC8 Plain text. Given any plan free-text field (`groups[i].name`, `groups[i].equivalents[j].food|measure|foodId`, `slots[i].notes`, `rules[i].text`, root `notes`, any target's `method`) that contains a character matching `/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u{E0000}-\u{E007F}]/u` (NUL, tab, CR/LF, other controls, soft hyphen, zero-width and bidi marks, BOM, tag characters, line/paragraph separators) or a lone surrogate, When validated, Then `ok === false` with exactly one issue for that field, `{ code: 'badText', path }`, with no params. `badText` is checked before `blank` and `tooLong`. Accents, `º`/`ª`, `½`, NBSP and single emoji (with a variation selector) stay valid; ZWJ emoji sequences are rejected (029a's accepted trade-off). Nothing is stripped or normalised: the validator only rejects.
- [ ] AC9 Closure. For any content with `ok: true`, every string value anywhere in it passes `isPlainText` (slugs and enums already guarantee it; this pins it). `saveDraft` and `activateDraft` therefore return `invalid` for such text, including a draft stored before the rule existed.
- [ ] AC10 One rule. `isPlainText` in `src/text.ts` is the only implementation; `context/validate.ts` `checkLabel` calls it and keeps its behaviour (`badShape`), so 029a's tests stay green unchanged.
- [ ] Privacy (versions half of 020): the mutators and `activeVersion` act for the given `personId` only. Other people's versions are read only for `id`/`personId`, are returned as the same object references, never appear in `changed`, and never influence the outcome: for an op by P that names no version of Q, the result on `history` equals the result on P's own versions alone, even when Q's versions are malformed. An `id`/`draftId` that names Q's version returns `personMismatch` with nothing changed. Issues carry only code, path and numeric params, so a failure never echoes plan text.
- [ ] pt-PT copy / a11y: N/A (no UI). 023 maps `badText` and every `VERSION_ERRORS` entry to neutral pt-PT messages; both are exported `const` tuples so the catalog can check completeness.
- [ ] Token budget (if MCP): N/A (no MCP change). `badText` is one compact issue like any other.

## Design
- **Domain (pure)**, `packages/domain/src/`:
  - `text.ts` (new, ~12 lines): `isPlainText(s: string): boolean`, holding the two regexes moved verbatim from `context/validate.ts` (`UNSAFE_LABEL_RE`, `LONE_SURROGATE_RE`) with their comment. Re-exported from `src/index.ts` so 022a's boundary parser and later text fields (recipes 026) reuse it.
  - `context/validate.ts`: `checkLabel` calls `isPlainText`; the private regexes are deleted. No behaviour change.
  - `plan-rules/validate.ts`: add `'badText'` to `PLAN_ISSUE_CODES`; in the `text` helper (which `optText` also uses) add `else if (!isPlainText(v)) err('badText', p)` right after the type check. Update the doc comment: `ok: true` now also means every string is plain text.
  - `plan-rules/versions.ts` (new, ~125 lines):
    - `VERSION_ERRORS = ['invalid', 'notFound', 'notDraft', 'badDate', 'effectiveFromBeforeActive', 'personMismatch', 'corruptHistory', 'duplicateId'] as const`; `VersionError`; `VersionHistory = readonly PlanRulesVersion[]`; `VersionChange { history; changed }`; `VersionResult = Result<VersionChange, VersionError, PlanIssueCode>`.
    - `activeVersion(history, personId): PlanRulesVersion | null`.
    - `saveDraft(history, personId, { id, content, source, at }): VersionResult`. Order: `corruptHistory` → `id` names another person's version: `personMismatch` → `invalid` → replace the open draft, or (`duplicateId` | create).
    - `activateDraft(history, personId, { draftId, effectiveFrom, at }): VersionResult`, order as AC4. Dates compare with `daysBetween` from `src/dates.ts`.
    - `value.history` keeps the input order (replacements in place, a new draft appended). Replacement matches on `id` **and** `personId`, so another person's row can never be overwritten. Ids and timestamps are injected: no clock, no randomness (purity lint).
  - `plan-rules/index.ts`: export the above. `src/index.ts` already re-exports `plan-rules`.
- **API / MCP**: none (022a calls `saveDraft`; 023 calls `activateDraft`). **DB**: none. **UI**: none.
- **Decisions** (planner defaults; the implementing PR records them as the next free ADR, next to PR #28's PlanRules ADR):
  - Unsafe text gets its own code `badText`, not 029a's `badShape`. The rule is identical; the code differs because plan-rules already separates causes (`badSlug`, `unknownKey`), and 022 answers `badShape` by re-sending the whole draft shape, which would mislead a Claude that sent a correct string with a line break in it.
  - `saveDraft` gains `duplicateId`/`personMismatch` for a colliding injected `id` (020 left this open); `changed` is in safe write order; `activeVersion` returns `null` on two actives; `corruptHistory` also covers repeated ids and an active without `effectiveFrom`.
- **Files** (~165 source + ~370 tests + ~35 docs ≈ 570 lines):
  - Source: `src/text.ts`, `src/index.ts`, `src/context/validate.ts`, `src/plan-rules/{validate,versions,index}.ts`.
  - Tests: `src/plan-rules/versions.test.ts` (new), `src/plan-rules/validate.test.ts`, `test/arbitraries/plan-rules.ts` (+ `unsafeCodePointArb`, `versionOpArb`).
  - Docs: `docs/decisions.md`, `docs/domain-model.md` (Versions and Validation lines), `docs/backlog.md`, `docs/progress.md`; delete the stub `docs/specs/020a-plan-rules-versions.md` that PR #28 adds and repoint spec 020's "Moved to 020a" links to this file.

## Test plan
- **Property tests** (fast-check, fixed seed, ≥ 200 runs, synthetic persons `p-a`/`p-b`, content from `validPlanArb`):
  - P6 lifecycle (020's P6): reduce ≤ 25 random ops over one shared history. Ops: save (valid or single-fault content), activate (own draft id, own non-draft id, the other person's id, an unknown id; dates from a small pool that includes `2026-02-30`). Ids and `at` come from counters. The test's own small model predicts each outcome (ok, or the exact AC2/AC4 error). After every step:
    - ≤ 1 active and ≤ 1 draft per person; an active has `effectiveFrom` and `activatedAt`, a draft has neither.
    - Version numbers per person are unique and increase in creation order; no version disappears.
    - Statuses only move draft → active → superseded (compared per id with the previous step).
    - Non-draft `JSON.stringify(content)` equals its snapshot taken at activation; the AC6 field list is unchanged.
    - Successive actives per person have non-decreasing `effectiveFrom`.
    - An open draft's `basedOn` equals the person's active `version` (or `null`).
    - Every version's content passes `validatePlanRules`.
    - A failed op leaves the (deep-frozen) history deep-equal to its snapshot; an op naming the other person's id returns `personMismatch`.
    - `changed` holds only the acting person's versions; the other person's versions are `===` the input objects.
  - P6b non-interference (Privacy): for a P6 history and an op by `p-a` that names no `p-b` id, `changed` and the error on the full history deep-equal those on `p-a`'s versions alone, and also after duplicating `p-b`'s active (malformed for `p-b` only).
  - T1 plain text: for each AC8 path class × `unsafeCodePointArb` (029a's ranges: C0, C1, U+061C, U+200B–200F, U+202A–202E, U+2060, U+2066–2069, U+2028/2029, U+FEFF, tags, plus U+0000, U+00AD and lone high/low surrogates) at the start, middle or end of a `"§"`-marked string → exactly one error, `badText` at that path, and `JSON.stringify(result)` contains no `"§"`.
  - T2 closure (AC9): inject an unsafe code point into any string leaf of a valid plan (text, id, `groupId`, enum) → `ok === false`.
  - T3 accepts: `validPlanArb` with texts drawn from `ação`, `Pão de centeio`, `½ chávena`, `1.ª colher`, a string with NBSP, `🍽️` → no errors.
  - Existing P1–P5 and P7 of 020 stay green; `validPlanArb` texts are already plain.
- **Example tests**:
  - Versions: first draft is v1 with `basedOn: null`; re-save keeps id, number and `createdAt`; a draft after activation has `basedOn` = the active; backdating to exactly the active's date is ok and one day earlier is `effectiveFromBeforeActive`; each AC7 malformed history → `corruptHistory` and `activeVersion` → `null` for two actives; `duplicateId`; `changed` order on a second activation; the pinned export list (AC5).
  - Text: a tab-only required name → `badText` (not `blank`); 81 chars with `\n` → one `badText` (not `tooLong`); `'   '` → `blank`; `Arroz` + `Arro​z` in one group → `badText` (no longer a `duplicateFood` bypass); `saveDraft` with a bidi override in `notes` → `invalid`; a hand-built stored draft with a NUL in a name → `activateDraft` returns `invalid`.
  - Update 020's existing `blank name` fault from `'  \t'` to spaces (a tab is now `badText`).
- **Contract tests**: none (no API/MCP). 022 keeps its "MCP cannot activate" test. **E2E**: none (no UI).
- Domain coverage stays ≥ 90% (target 100% for `plan-rules/` and `text.ts`); `pnpm check` green.

## Out of scope
- Tables, storage, MCP tool and import prompt (022a/022b); activation UI, diff and pt-PT messages (023); discarding a draft (a DB delete in 022/023).
- Normalising or stripping text (the importer's job, if wanted), a trim rule for plan text (020 did not adopt one), runtime checks of `source`/`at`/`id` formats (server-injected; 022a parses `source`).
- A policy for future `effectiveFrom` dates: activation is immediate (020); the domain only enforces a real date that is not earlier than the current active's.
- Any change to bounds, tolerance, warnings or 029a's issue codes.

## Risks / notes
- **Critical**: the reviewer checks that no export other than `activateDraft` yields a new `active`; that every failure returns no version objects; that P's outcome never depends on Q's rows; and that `ok: true` content can be written to `jsonb` and shown in a digest line unchanged.
- `personMismatch` vs `notFound` tells the caller that an id exists for someone else. The domain keeps both (020), as defence in depth for a caller that passes a mixed history. 022a/023 load history through `ScopedDb` (own rows only) and must map both to the same external response, so there is no cross-member oracle.
- Line breaks are rejected in `notes` too. Text copied from a PDF often carries `\n`, soft hyphens or zero-width spaces, so an import can get `badText` until the sender joins lines with a space. 022b's prompt should say "single-line plain text" (a note for 022, not part of this item); Claude must fix and resend, never drop the note.
- The rule tightens before any plan is stored: 022a is the first writer and needs `saveDraft` from this item (its backlog `deps` list only 020 and should add 020a). So no stored version can violate it; AC4's revalidation covers the rest.
- A stale `feat/020a-plan-rules-versions` branch holds an earlier `versions.ts` from before the validator took `unknown`. It may be used as a starting point, but it differs from this spec (`changed` order, own-first id lookup, AC7). Work on `feat/020a-plan-rules-versioning`, text-rule commit first.
- Size: if the diff exceeds ~600 lines, land the text rule (AC8–AC10, T1–T3) as its own PR first; it does not depend on `versions.ts`.
- Fixtures are synthetic only. Never read `data/`.

## Loop decision (2026-11-30)
- **Line breaks in `notes`:** free-text `notes` fields accept `\n`, with `\r\n` normalised to `\n` before validation, because dietitian notes copied from a PDF are naturally multi-line. Every other character the plain-text rule rejects stays rejected, including `\r` on its own, tabs and soft hyphens. Single-line fields (names, labels) reject line breaks as specified.
