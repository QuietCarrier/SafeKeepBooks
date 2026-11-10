#!/usr/bin/env python3
"""Install edition apps that are not already in the official ERPNext image."""

from __future__ import annotations

import json
import re
import shlex
import subprocess
import sys
from pathlib import Path

BRANCH_RE = re.compile(r"^[\w./-]{1,80}$")
URL_RE = re.compile(r"^https://[^\s]+$")


def main() -> None:
    path = Path("/tmp/extra-apps.json")
    if not path.is_file():
        return
    apps = json.loads(path.read_text() or "[]")
    if not apps:
        return
    for app in apps:
        name = app["name"]
        url = app["url"]
        branch = app["branch"]
        if not URL_RE.fullmatch(url) or not BRANCH_RE.fullmatch(branch) or not BRANCH_RE.fullmatch(name):
            raise SystemExit(f"Refusing extra app {app!r}")
        inner = " ".join(
            [
                ". /home/frappe/.nvm/nvm.sh",
                "&& cd /home/frappe/frappe-bench",
                "&& bench get-app --overwrite --branch",
                shlex.quote(branch),
                shlex.quote(url),
                "&& bench build --app",
                shlex.quote(name),
            ]
        )
        print(f"Installing extra app {name} from {url} ({branch})", flush=True)
        subprocess.check_call(["su", "-", "frappe", "-c", inner])


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
