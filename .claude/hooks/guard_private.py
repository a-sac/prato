#!/usr/bin/env python3
"""PreToolUse guard: blocks writes to secrets/private data and dangerous shell commands.

Exit code 2 = block (stderr is shown to Claude). Exit 0 = allow.
"""
import json
import re
import sys

data = json.load(sys.stdin)
tool = data.get("tool_name", "")
inp = data.get("tool_input", {}) or {}

def block(msg: str) -> None:
    print(f"BLOCKED by guard_private: {msg}", file=sys.stderr)
    sys.exit(2)

SECRET_FILE = re.compile(r"(^|/)\.env(\.[^/]*)?$")
EXAMPLE = re.compile(r"\.env\.example$")
PRIVATE_DIR = re.compile(r"(^|/)data/(?!README\.md$)")

if tool in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
    path = inp.get("file_path", "") or inp.get("notebook_path", "")
    if SECRET_FILE.search(path) and not EXAMPLE.search(path):
        block(f"writing secret file {path} is not allowed")
    if PRIVATE_DIR.search(path):
        block(f"writing into private data/ ({path}) is not allowed; data/ is owner-only")
    if path.lower().endswith(".pdf"):
        block("writing PDFs into the repo is not allowed")

if tool == "Read":
    path = inp.get("file_path", "")
    if SECRET_FILE.search(path) and not EXAMPLE.search(path):
        block(f"reading secret file {path} is not allowed")

if tool == "Bash":
    cmd = inp.get("command", "")
    rules = [
        (r"git\s+push\b[^\n]*(--force|-f\b|--force-with-lease)", "force push"),
        (r"git\s+push\b[^\n]*\b(origin\s+)?main\b", "pushing to main (main only changes via reviewed PR)"),
        (r"git\s+(add|commit)\b[^\n]*\bdata/", "staging private data/"),
        (r"git\s+add\s+(-f|--force)", "force-adding ignored files"),
        (r"\b(cat|less|head|tail|grep|sed|awk)\b[^\n|]*\.env(\.[a-z]+)?\b(?!\.example)", "reading .env secrets"),
        (r"rm\s+-rf?\s+(/|~|\$HOME)(\s|$)", "destructive rm"),
        (r"gh\s+repo\s+delete", "deleting the repo"),
        (r"gh\s+pr\s+merge\b[^\n]*--admin", "admin-bypass merge"),
    ]
    for pat, why in rules:
        if re.search(pat, cmd):
            block(why)

sys.exit(0)
