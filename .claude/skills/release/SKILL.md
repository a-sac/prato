---
name: release
description: Prepare a develop → main release PR with a changelog and test checklist for the owner.
---
1. `git fetch && git log origin/main..origin/develop --oneline`; group by conventional type into a `CHANGELOG.md` entry (delegate to the `scout` agent).
2. Open the PR `develop → main` with the changelog, the milestone's acceptance scenarios as a checklist, the preview URL and any migration notes. Label it `needs-you`.
3. Never merge it yourself.
