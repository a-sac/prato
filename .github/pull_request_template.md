## Summary

## Spec / backlog item
docs/specs/NNN-…

## Acceptance criteria
- [ ] …

## Checklist
- [ ] `pnpm check` green
- [ ] Privacy scoping tested (if person data touched)
- [ ] pt-PT strings in the catalog; a11y checked
- [ ] Token budget OK (if MCP changed)
- [ ] No personal data / secrets
- [ ] Release PR (develop → main) only, not feature PRs: if it carries a migration under `apps/app/server/db/migrations/`, the Neon manual snapshot was taken (docs/RUNBOOK.md, Backups and restore)
