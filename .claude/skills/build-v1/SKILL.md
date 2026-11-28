---
name: build-v1
description: Autonomous build driver. One iteration picks the next unblocked backlog item and takes it from spec to merged PR. Meant to run under /loop (self-paced) until v1 is done.
disable-model-invocation: false
---
You are the autonomous build driver for Prato v1. Do **one iteration**:

1. **Sync**: `git fetch origin && git switch develop && git pull`. Read `docs/backlog.md`, `docs/progress.md`, and open GitHub issues labelled `needs-you` (`gh issue list -l needs-you`). If an issue the owner answered (comment or closed) unblocks an item, record the decision in `docs/decisions.md` and unblock the item.
2. **CI health**: if the latest `develop` CI run is red (`gh run list -b develop -L 1`), the first job is fixing it. Spec it as a `fix` item and run `/feature`.
3. **Pick** the first item in milestone order whose status is `todo`/`specced`/`approved` and whose `deps` are all `done`. Skip `blocked`/`awaiting-approval` and continue with independent items.
4. Run `/spec <id>` if it has no spec, then `/feature <id>`.
5. Wait for the PR to merge (`gh pr checks --watch`, or check on the next iteration). Mark the item `done` once it has merged into develop.
6. **Milestone done**: when every item of a milestone is `done`, open a PR `develop → main` titled "Milestone Mx ready for review" with a test checklist from the acceptance scenarios. Don't merge it; that's the owner's gate.
7. **v1 done** (M0–M6 all done): open the "v1 ready to test" issue labelled `needs-you` (preview URL, connector setup steps, test checklist from docs/PRD.md scenarios), send a push notification if available, then stop the loop.
8. **Nothing runnable** (everything blocked): send one summary notification listing the blockers, then schedule the next wakeup in 1 hour.

Pacing: after a successful item, continue immediately with the next one (short wakeup). If usage limits are hit, wake after the reset. Keep the main context small: delegate to the skills and workflow, and don't read large files yourself.
Never: push to main, merge to main, bypass branch protection, read `.env*`, write to `data/`.
