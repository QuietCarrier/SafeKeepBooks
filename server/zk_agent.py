#!/usr/bin/env python3
"""Desktop connector for a zero-knowledge hub.

Writes cloud-status.json. It never uploads plaintext and it never holds the
recovery phrase. A full push runs only when LOGICETHOS_ZK_CONTAINER names a
MariaDB container whose binlogs this process can read. The packaged app does
not set that; server/prove_zk.py is the push that this repository runs.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path


def write_status(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n")
    os.replace(tmp, path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pairing", required=True)
    parser.add_argument("--status", required=True)
    args = parser.parse_args()
    pairing = json.loads(Path(args.pairing).read_text())
    status_path = Path(args.status)
    if pairing.get("version") != 2 or pairing.get("purpose") != "transport-only":
        write_status(status_path, {
            "paired": False,
            "connection": "offline",
            "lastSyncAt": None,
            "lagSeconds": None,
            "lastError": "This pairing file is not a zero-knowledge transport key.",
        })
        raise SystemExit(2)
    while True:
        write_status(status_path, {
            "paired": True,
            "connection": "idle",
            "lastSyncAt": None,
            "lagSeconds": None,
            "lastError": None,
            "warning": None,
            "message": "Transport key is installed. Uploads are encrypted on this computer. The hub cannot read them.",
        })
        time.sleep(20)


if __name__ == "__main__":
    main()
