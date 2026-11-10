#!/usr/bin/env python3
"""SSH shell for a hub customer. It stores and returns ciphertext only.

`put <kind>` reads an encrypted object from stdin.
`get <sha256>` writes that ciphertext to stdout.
`list` prints sizes and times, never contents.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from logicethos_zk.store import get_object, list_objects, load_meta, put_object  # noqa: E402


def customer_id() -> str:
    user = os.environ.get("USER", "")
    if not user.startswith("le-"):
        sys.exit("not a Logic Ethos customer account")
    return user[3:]


def hub_root() -> Path:
    pointer = Path("/etc/logicethos-hub.root")
    if not pointer.is_file():
        sys.exit("hub root is not configured")
    return Path(pointer.read_text().strip())


def command_line() -> str:
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "").strip()
    if not command and len(sys.argv) >= 3 and sys.argv[1] == "-c":
        command = sys.argv[2].strip()
    return command


def main() -> None:
    command = command_line()
    if not command:
        sys.exit("interactive login is disabled")
    root = hub_root()
    ident = customer_id()
    parts = command.split()
    verb = parts[0]
    if verb == "list":
        meta = load_meta(root, ident)
        sys.stdout.write(
            json.dumps(
                {
                    "bytesUsed": meta.get("bytesUsed", 0),
                    "quota": meta.get("quota"),
                    "lastUpload": meta.get("lastUpload"),
                    "objects": list_objects(root, ident),
                }
            )
            + "\n"
        )
        return
    if verb == "put" and len(parts) == 2:
        payload = sys.stdin.buffer.read()
        item = put_object(root, ident, parts[1], payload)
        sys.stdout.write(json.dumps(item) + "\n")
        return
    if verb == "get" and len(parts) == 2:
        sys.stdout.buffer.write(get_object(root, ident, parts[1]))
        return
    sys.exit("command not allowed")


if __name__ == "__main__":
    main()
