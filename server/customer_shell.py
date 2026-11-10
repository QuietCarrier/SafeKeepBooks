#!/usr/bin/env python3
"""SSH shell for a hub customer. It stores and returns ciphertext only.

`put <kind>` reads an encrypted object from stdin.
`get <sha256>` writes that ciphertext to stdout.
`list` prints sizes and times, never contents.
`devices` lists computers that may upload, without their keys.
`enroll <label>` reads a public key from stdin and adds that computer.
`revoke <id>` removes one computer. The ciphertext stays.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from logicethos_zk.devices import (  # noqa: E402
    add_device,
    authorized_keys_text,
    load_devices,
    public_devices,
    remove_device,
    save_devices,
)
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


def devices_path(root: Path, ident: str) -> Path:
    return root / "customers" / ident / "devices.json"


def keys_path(root: Path) -> Path:
    return root / "homes" / os.environ["USER"] / "authorized_keys"


def write_keys(root: Path, devices: list[dict]) -> None:
    path = keys_path(root)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(authorized_keys_text(devices))
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
    os.chmod(path, 0o600)


def main() -> None:
    command = command_line()
    if not command:
        sys.exit("interactive login is disabled")
    root = hub_root()
    ident = customer_id()
    verb, _, rest = command.partition(" ")
    rest = rest.strip()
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
    if verb == "put" and rest and " " not in rest:
        payload = sys.stdin.buffer.read()
        item = put_object(root, ident, rest, payload)
        sys.stdout.write(json.dumps(item) + "\n")
        return
    if verb == "get" and rest and " " not in rest:
        sys.stdout.buffer.write(get_object(root, ident, rest))
        return
    if verb == "devices":
        sys.stdout.write(json.dumps(public_devices(load_devices(devices_path(root, ident)))) + "\n")
        return
    if verb == "enroll":
        public_key = sys.stdin.read().strip()
        current = load_devices(devices_path(root, ident))
        updated, device = add_device(current, public_key, rest or "This computer")
        save_devices(devices_path(root, ident), updated)
        write_keys(root, updated)
        sys.stdout.write(json.dumps({
            "id": device["id"],
            "label": device["label"],
            "fingerprint": device["fingerprint"],
        }) + "\n")
        return
    if verb == "revoke" and rest and " " not in rest:
        current = load_devices(devices_path(root, ident))
        try:
            updated = remove_device(current, rest)
        except ValueError as exc:
            sys.exit(str(exc))
        save_devices(devices_path(root, ident), updated)
        write_keys(root, updated)
        sys.stdout.write(json.dumps(public_devices(updated)) + "\n")
        return
    sys.exit("command not allowed")


if __name__ == "__main__":
    main()
