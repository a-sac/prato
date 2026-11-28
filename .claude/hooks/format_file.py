#!/usr/bin/env python3
"""PostToolUse: run prettier + eslint --fix on the edited file only (fast, best effort)."""
import json
import os
import subprocess
import sys

data = json.load(sys.stdin)
path = (data.get("tool_input") or {}).get("file_path", "")
root = os.environ.get("CLAUDE_PROJECT_DIR", os.getcwd())
if not path or not os.path.exists(path) or not os.path.exists(os.path.join(root, "node_modules")):
    sys.exit(0)
ext = os.path.splitext(path)[1]
if ext in (".ts", ".tsx", ".js", ".jsx", ".mjs", ".json", ".md", ".css", ".yml", ".yaml"):
    subprocess.run(["pnpm", "exec", "prettier", "--write", "--log-level", "warn", path], cwd=root)
if ext in (".ts", ".tsx", ".js", ".jsx", ".mjs"):
    r = subprocess.run(["pnpm", "exec", "eslint", "--fix", path], cwd=root, capture_output=True, text=True)
    if r.returncode != 0:
        # surface remaining lint errors to Claude without blocking
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
              "additionalContext": "eslint issues remain:\n" + (r.stdout or r.stderr)[-3000:]}}))
sys.exit(0)
