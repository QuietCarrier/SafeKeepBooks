#!/usr/bin/env python3
"""Login shell for one hub customer account.

`ssh -N -R` never starts a shell, so the reverse tunnel is unaffected.
A normal command may only ask for status or run rsync into this customer's
attachments directory.
"""

from __future__ import annotations

import json
import os
import shlex
import sys
from pathlib import Path


def customer_id_from_user() -> str:
    user = os.environ.get("USER", "")
    if not user.startswith("le-"):
        sys.exit("not a Logic Ethos customer account")
    return user[3:]


def hub_root() -> Path:
    pointer = Path("/etc/logicethos-hub.root")
    if not pointer.is_file():
        sys.exit("hub root is not configured")
    return Path(pointer.read_text().strip())


def main() -> None:
    customer_id = customer_id_from_user()
    root = hub_root()
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "").strip()
    if not command and len(sys.argv) >= 3 and sys.argv[1] == "-c":
        command = sys.argv[2].strip()
    if not command:
        sys.exit("interactive login is disabled")
    if command == "status":
        status = root / "customers" / customer_id / "status.json"
        sys.stdout.write(status.read_text() if status.is_file() else "{}\n")
        return
    if command.startswith("rsync --server"):
        attachments = root / "customers" / customer_id / "plain" / "attachments"
        if not attachments.is_dir():
            sys.exit("attachments volume is not mounted")
        os.chdir(attachments)
        argv = shlex.split(command)
        os.execvp(argv[0], argv)
    sys.exit("command not allowed")


if __name__ == "__main__":
    main()
