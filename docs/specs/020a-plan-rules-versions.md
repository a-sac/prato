---
id: 020a
slug: plan-rules-versions
milestone: M2
critical: true         # plan authority (safety 2) and privacy boundary
deps: [020]
blocked_on: ""
---

# 020a — Domain: PlanRules version lifecycle

## Goal
Split from spec 020 by its size rule; the split is an agent decision recorded in ADR-025, not an owner approval. The acceptance criteria are inherited unchanged from spec 020, which the owner approved in ADR-022. Add the pure version lifecycle on top of 020's model and validator: Prato saves only drafts, and only an explicit activation turns a draft into the active plan (safety 2).

## Acceptance criteria
Exactly spec 020's **AC9 (drafts only)**, **AC10 (explicit activation)**, **AC11 (immutability)** and the **privacy** criterion for versions (`saveDraft`/`activateDraft`/`activeVersion` take the acting `personId`, consider only that person's versions, and return `personMismatch` with no changes for another person's `draftId`). See `docs/specs/020-plan-rules-model.md`.

## Design
As in spec 020: `packages/domain/src/plan-rules/versions.ts` (`activeVersion`, `saveDraft`, `activateDraft`, returning `Result<{ history; changed }, VersionError>`), with injected ids and timestamps, and `corruptHistory` for malformed history. `saveDraft` also returns `duplicateId` when a new draft's injected id already exists in the history.

## Test plan
Spec 020's P6 lifecycle property test (seeded, ≥ 200 runs) and its version examples: re-saving a draft, `badDate` (`2026-02-30`), `effectiveFromBeforeActive`, `corruptHistory`, `personMismatch`.

## Out of scope
As in spec 020 (DB, MCP and UI in 022/023).
