---
name: feature
description: Run the multi-agent feature workflow (implement → checks → parallel reviewers → verify → fix → PR to develop with auto-merge) for a specced backlog item.
argument-hint: <backlog id>
disable-model-invocation: false
---
Run the saved workflow `feature` for backlog item `$ARGUMENTS`:

1. Read `docs/specs/$ARGUMENTS-*.md` and get its `id`, `slug` and `critical` flag. The item must be `specced` (or `approved` if critical).
2. Read the current Claude plan tier from `docs/progress.md` (`plan: max|pro`, default max).
3. Call the Workflow tool with `name: "feature"` and args `{id, slug, spec, critical, plan}`.
4. When it finishes, update `docs/backlog.md` (`in-review`, `done` once merged, `failed` or `blocked`) and append one line to `docs/progress.md`: date, id, status, PR URL, rounds and open findings.
5. If the status is `blocked`, `failed-checks` or `needs-review`, run `/blocker` with the details.
