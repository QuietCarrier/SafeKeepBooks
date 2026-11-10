"""Ciphertext-only customer store. Objects are opaque. Metadata is size and time."""

from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_QUOTA = 20 * 1024 * 1024 * 1024


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def customer_dir(hub: Path, customer_id: str) -> Path:
    return hub / "customers" / customer_id


def meta_path(hub: Path, customer_id: str) -> Path:
    return customer_dir(hub, customer_id) / "meta.json"


def load_meta(hub: Path, customer_id: str) -> dict:
    path = meta_path(hub, customer_id)
    if not path.is_file():
        return {"customerId": customer_id, "quota": DEFAULT_QUOTA, "bytesUsed": 0, "objects": []}
    return json.loads(path.read_text())


def save_meta(hub: Path, customer_id: str, meta: dict) -> None:
    path = meta_path(hub, customer_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(meta, indent=2) + "\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)
    os.chmod(path, 0o644)


def ensure_customer(hub: Path, customer_id: str, quota: int = DEFAULT_QUOTA) -> dict:
    meta = load_meta(hub, customer_id)
    meta.setdefault("quota", quota)
    meta.setdefault("bytesUsed", 0)
    meta.setdefault("objects", [])
    (customer_dir(hub, customer_id) / "objects").mkdir(parents=True, exist_ok=True)
    save_meta(hub, customer_id, meta)
    return meta


def put_object(hub: Path, customer_id: str, kind: str, payload: bytes) -> dict:
    if kind not in {"wrap", "base", "binlog", "attach", "manifest"}:
        raise ValueError(f"Unknown object kind {kind}")
    meta = ensure_customer(hub, customer_id)
    digest = hashlib.sha256(payload).hexdigest()
    existing = next((item for item in meta["objects"] if item["sha256"] == digest), None)
    if existing:
        return existing
    if meta["bytesUsed"] + len(payload) > meta["quota"]:
        raise RuntimeError(
            f"Quota exceeded for {customer_id}: {meta['bytesUsed'] + len(payload)} > {meta['quota']}"
        )
    path = customer_dir(hub, customer_id) / "objects" / digest
    path.write_bytes(payload)
    os.chmod(path, 0o644)
    item = {"sha256": digest, "kind": kind, "size": len(payload), "uploadedAt": _now()}
    meta["objects"].append(item)
    meta["bytesUsed"] += len(payload)
    meta["lastUpload"] = item["uploadedAt"]
    save_meta(hub, customer_id, meta)
    return item


def get_object(hub: Path, customer_id: str, digest: str) -> bytes:
    path = customer_dir(hub, customer_id) / "objects" / digest
    if not path.is_file():
        raise FileNotFoundError(digest)
    return path.read_bytes()


def list_objects(hub: Path, customer_id: str, kind: str | None = None) -> list[dict]:
    meta = load_meta(hub, customer_id)
    objects = meta["objects"]
    if kind:
        objects = [item for item in objects if item["kind"] == kind]
    return objects


def plaintext_leaks(hub: Path, customer_id: str, needle: str) -> bool:
    folder = customer_dir(hub, customer_id) / "objects"
    if not folder.is_dir():
        return False
    raw = needle.encode()
    return any(raw in path.read_bytes() for path in folder.iterdir() if path.is_file())
