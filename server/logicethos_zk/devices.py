"""Transport devices. A device key can upload ciphertext. It cannot decrypt it."""

from __future__ import annotations

import base64
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def fingerprint(public_key: str) -> str:
    parts = public_key.split()
    if len(parts) < 2:
        raise ValueError("That is not an SSH public key")
    digest = hashlib.sha256(base64.b64decode(parts[1])).digest()
    return "SHA256:" + base64.b64encode(digest).decode().rstrip("=")


def normalise_public_key(public_key: str) -> str:
    parts = public_key.split()
    if len(parts) < 2 or not parts[0].startswith("ssh-"):
        raise ValueError("That is not an SSH public key")
    return parts[0] + " " + parts[1]


def new_device(public_key: str, label: str) -> dict:
    key = normalise_public_key(public_key)
    name = " ".join((label or "This computer").split())[:80] or "This computer"
    return {
        "id": os.urandom(4).hex(),
        "label": name,
        "fingerprint": fingerprint(key),
        "publicKey": key,
        "enrolledAt": _now(),
    }


def load_devices(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    payload = json.loads(path.read_text())
    return list(payload.get("devices") or [])


def save_devices(path: Path, devices: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"devices": devices}, indent=2) + "\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)
    os.chmod(path, 0o644)


def authorized_keys_text(devices: list[dict]) -> str:
    return "".join("restrict " + item["publicKey"] + "\n" for item in devices)


def public_devices(devices: list[dict]) -> list[dict]:
    return [
        {
            "id": item["id"],
            "label": item["label"],
            "fingerprint": item["fingerprint"],
            "enrolledAt": item["enrolledAt"],
        }
        for item in devices
    ]


def add_device(devices: list[dict], public_key: str, label: str) -> tuple[list[dict], dict]:
    key = normalise_public_key(public_key)
    for item in devices:
        if item["publicKey"] == key:
            return devices, item
    created = new_device(key, label)
    return devices + [created], created


def remove_device(devices: list[dict], device_id: str) -> list[dict]:
    remaining = [item for item in devices if item["id"] != device_id]
    if len(remaining) == len(devices):
        raise ValueError(f"No computer with id {device_id}")
    return remaining
