---
id: 014b
slug: revoke-drop-row
milestone: M1
critical: false        # UI-only follow-up; the server revoke (013c) is unchanged
deps: [014]
blocked_on: ""
---

# 014b — Connections list: drop the revoked row even if the refetch fails

## Goal
In Eu → Ligar ao Claude, after "Desligar" (one) or "Desligar todos" succeeds (or the server answers 404, which counts as gone), the list refetches. If that refetch fails, the old cached data stays, so the revoked row is still shown next to the success message. This is a review follow-up from PR 65. The fix: once the server says the connection is gone, update the cached list locally before the refetch.

## Acceptance criteria
- AC1: After a successful single revoke, the revoked row is removed from the `['claude', 'connections']` cache (`setQueryData`) before invalidation. Other rows stay.
- AC2: After a successful "Desligar todos", the cache becomes the empty list, so the empty state shows.
- AC3: A 404 on revoke behaves like success (already the rule in 014) and also drops the row.
- AC4: If the follow-up refetch fails, the screen still shows the list without the revoked row(s) and the success status. It does not show the load-failed state over a list that is still correct.
- AC5: Focus after a revoke still follows 014's rule (next row's button, else the heading/empty state).
- AC6: No change to network calls, the API, MCP or i18n keys (unless a key is strictly needed; then pt-PT only in the catalog).

## Test plan
- Component tests in `apps/app/src/screens/ligar-claude.test.tsx` with the fake `ClaudeApi`: revoke one and revoke all, where the list call fails after the revoke. Assert the row is gone, the success status shows and the load-failed state does not. Also cover the 404 path.
- No e2e change needed; the existing `e2e/ligar-claude.spec.ts` must stay green.

## Size
About 20 lines in `apps/app/src/claude/ConnectionList.tsx` and about 60 lines of tests.
