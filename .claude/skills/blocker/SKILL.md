---
name: blocker
description: Escalate a decision to the owner as a GitHub issue labelled needs-you (with options and a recommendation), notify them, and move on.
argument-hint: <short question>
disable-model-invocation: false
---
Escalate: `$ARGUMENTS`

1. Check that it really needs the owner: money, product direction, irreversible security/data choices, a critical spec approval, or something only they can do (accounts, secrets, physical device tests). If not, pick the recommended default, log it in `docs/decisions.md` and stop.
2. `gh issue create -l needs-you -t "<question>"` with a body containing: context (≤ 5 lines), 2–4 options with trade-offs, **Recommendation**, what's blocked, and what the loop does meanwhile. Write it in English, with pt-PT terms where useful. No personal data.
3. Send a push notification if the tool is available: "Prato precisa de ti: <question> (issue #N)".
4. Mark the affected backlog item `blocked` with the issue number.
