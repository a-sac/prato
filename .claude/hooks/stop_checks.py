#!/usr/bin/env python3
"""Stop hook: if TS/JS files changed vs HEAD, run typecheck + tests for affected packages.

Blocks stopping (exit 2) with the failure summary so Claude fixes it. Skips when nothing changed,
when deps aren't installed, or when already re-entered from a stop hook (avoid loops).
"""
import json
import os
import subprocess
import sys

data = json.load(sys.stdin)
if data.get("stop_hook_active"):
    sys.exit(0)
root = os.environ.get("CLAUDE_PROJECT_DIR", os.getcwd())
if not os.path.exists(os.path.join(root, "node_modules")):
    sys.exit(0)

changed = subprocess.run(["git", "status", "--porcelain"], cwd=root, capture_output=True, text=True).stdout
files = [l[3:] for l in changed.splitlines() if l[3:].endswith((".ts", ".tsx", ".js", ".mjs"))]
if not files:
    sys.exit(0)

filters = set()
for f in files:
    if f.startswith("packages/domain/"):
        filters.add("@prato/domain")
    elif f.startswith("apps/app/"):
        filters.add("@prato/app")
if not filters:
    sys.exit(0)

args = []
for f in sorted(filters):
    args += ["--filter", f]
for script in ("typecheck", "test"):
    r = subprocess.run(["pnpm", *args, "run", script], cwd=root, capture_output=True, text=True)
    if r.returncode != 0:
        out = (r.stdout + r.stderr)[-4000:]
        print(f"`pnpm {script}` failed for {', '.join(sorted(filters))}. Fix before finishing:\n{out}", file=sys.stderr)
        sys.exit(2)
sys.exit(0)
