---
name: spec
description: Turn a backlog item into a spec at docs/specs/NNN-slug.md with acceptance criteria and test plan, using the planner agent (Opus).
argument-hint: <backlog id, e.g. 007>
disable-model-invocation: false
---
Create the spec for backlog item `$ARGUMENTS`.

1. Find the item in `docs/backlog.md`. If it's already `done` or `blocked`, stop and say so.
2. Delegate to the `planner` subagent: "Write docs/specs/<id>-<slug>.md for backlog item <id>: <title + notes>".
3. Check the result has every template section, testable criteria, and a `critical:` flag.
4. If the planner set `blocked_on`, run `/blocker` for it and mark the backlog item `blocked`.
5. Otherwise mark the item `specced` in `docs/backlog.md` and commit spec + backlog on `develop` (`docs: spec <id>`), then push develop through a PR only if branch protection requires it; otherwise push to develop.
6. Approval: if `critical: true` and `docs/decisions.md` doesn't already record the owner's approval for this id, open a `needs-you` issue via `/blocker` titled "Approve critical spec <id>" and leave the item `awaiting-approval`. Non-critical specs are auto-approved.
