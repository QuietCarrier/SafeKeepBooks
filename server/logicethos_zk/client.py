"""Encrypt MariaDB dumps, binlog tails, and attachments, then push ciphertext."""

from __future__ import annotations

import hashlib
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from .crypto import decrypt, encrypt
from .keystore import load_dek
from .store import get_object, list_objects, put_object


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def seal_record(dek: bytes, kind: str, header: dict, body: bytes) -> bytes:
    payload = json.dumps(header, sort_keys=True).encode() + b"\n" + body
    return encrypt(dek, payload, kind.encode())


def open_record(dek: bytes, kind: str, blob: bytes) -> tuple[dict, bytes]:
    raw = decrypt(dek, blob, kind.encode())
    line, body = raw.split(b"\n", 1)
    return json.loads(line.decode()), body


class SshHubClient:
    """Upload ciphertext with the customer's transport key. The key is not the data key."""

    def __init__(self, pairing: dict, key: Path, known: Path) -> None:
        self.pairing = pairing
        self.key = key
        self.known = known

    def _ssh(self, args: list[str], data: bytes | None = None) -> subprocess.CompletedProcess:
        command = [
            "ssh",
            "-i",
            str(self.key),
            "-p",
            str(self.pairing["hubPort"]),
            "-o",
            f"UserKnownHostsFile={self.known}",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "BatchMode=yes",
            "-o",
            "RequestTTY=no",
            "-T",
            f"{self.pairing['hubUser']}@{self.pairing['hubHost']}",
            *args,
        ]
        result = subprocess.run(command, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        if result.returncode != 0:
            raise RuntimeError(result.stderr.decode()[-500:] or "ssh command failed")
        return result

    def put(self, kind: str, payload: bytes) -> dict:
        result = self._ssh(["put", kind], data=payload)
        return json.loads(result.stdout.decode())

    def get(self, digest: str) -> bytes:
        return self._ssh(["get", digest]).stdout

    def list(self, kind: str | None = None) -> list[dict]:
        payload = json.loads(self._ssh(["list"]).stdout.decode())
        objects = payload["objects"]
        if kind:
            objects = [item for item in objects if item["kind"] == kind]
        return objects

    def devices(self) -> list[dict]:
        return json.loads(self._ssh(["devices"]).stdout.decode())

    def revoke(self, device_id: str) -> list[dict]:
        return json.loads(self._ssh(["revoke", device_id]).stdout.decode())


class HubClient:
    """Talks to the ciphertext store. Transport auth is the caller's problem."""

    def __init__(self, hub: Path, customer_id: str) -> None:
        self.hub = hub
        self.customer_id = customer_id

    def put(self, kind: str, payload: bytes) -> dict:
        return put_object(self.hub, self.customer_id, kind, payload)

    def get(self, digest: str) -> bytes:
        return get_object(self.hub, self.customer_id, digest)

    def list(self, kind: str | None = None) -> list[dict]:
        return list_objects(self.hub, self.customer_id, kind)


def push_wraps(client: HubClient, keystore_path: Path) -> None:
    store = json.loads(keystore_path.read_text())
    body = json.dumps(
        {"phraseWrap": store["phraseWrap"], "yubikeys": store.get("yubikeys") or []},
        sort_keys=True,
    ).encode()
    # The wrap file is already ciphertext. Store it as an opaque object too,
    # so a new laptop can download it. It does not contain the data key.
    client.put("wrap", body)


def dump_database(container: str, root_password: str, database: str) -> bytes:
    result = subprocess.run(
        [
            "sudo",
            "docker",
            "exec",
            container,
            "mariadb-dump",
            f"-p{root_password}",
            "--single-transaction",
            "--master-data=2",
            "--flush-logs",
            "--databases",
            database,
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    return result.stdout


def parse_binlog_anchor(dump: bytes) -> tuple[str, int]:
    text = dump.decode("utf-8", "replace")
    marker = "MASTER_LOG_FILE='"
    start = text.find(marker)
    if start < 0:
        raise RuntimeError("Dump has no binlog coordinates")
    rest = text[start + len(marker) :]
    filename, rest = rest.split("'", 1)
    pos = rest.split("MASTER_LOG_POS=", 1)[1].split(";", 1)[0]
    return filename, int(pos)


def push_base(client: HubClient, dek: bytes, dump: bytes) -> dict:
    filename, position = parse_binlog_anchor(dump)
    blob = seal_record(
        dek,
        "base",
        {"binlogFile": filename, "binlogPos": position, "createdAt": _now()},
        dump,
    )
    item = client.put("base", blob)
    item["binlogFile"] = filename
    item["binlogPos"] = position
    return item


def binlog_files(datadir: Path) -> list[Path]:
    files = sorted(path for path in datadir.glob("*-bin.[0-9]*") if path.is_file() and not path.name.endswith(".index"))
    files += sorted(path for path in datadir.glob("mysql-bin.[0-9]*") if path.is_file())
    files += sorted(path for path in datadir.glob("laptop-bin.[0-9]*") if path.is_file())
    # unique, stable
    seen = []
    for path in files:
        if path not in seen and path.suffix != ".index" and "index" not in path.name:
            seen.append(path)
    return seen


def push_binlogs(client: HubClient, dek: bytes, datadir: Path, cursor: dict) -> dict:
    uploaded = cursor.setdefault("binlog", {})
    new = 0
    subprocess.run(["sudo", "chmod", "-R", "a+rX", str(datadir)], check=False)
    for path in binlog_files(datadir):
        size = path.stat().st_size
        already = int(uploaded.get(path.name, 0))
        if size <= already:
            continue
        chunk = path.read_bytes()[already:size]
        blob = seal_record(
            dek,
            "binlog",
            {"file": path.name, "start": already, "end": size},
            chunk,
        )
        client.put("binlog", blob)
        uploaded[path.name] = size
        new += 1
    cursor["binlog"] = uploaded
    return {"segments": new, "cursor": uploaded}


def push_attachments(client: HubClient, dek: bytes, folder: Path, cursor: dict) -> dict:
    known = cursor.setdefault("files", {})
    sent = 0
    manifest = []
    if folder.is_dir():
        for path in sorted(item for item in folder.rglob("*") if item.is_file()):
            data = path.read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            rel = str(path.relative_to(folder))
            if digest not in known:
                blob = seal_record(dek, "attach", {"path": rel, "sha256": digest}, data)
                item = client.put("attach", blob)
                known[digest] = item["sha256"]
                sent += 1
            manifest.append({"path": rel, "sha256": digest, "blob": known[digest]})
    manifest_blob = seal_record(dek, "manifest", {"createdAt": _now()}, json.dumps(manifest).encode())
    client.put("manifest", manifest_blob)
    cursor["files"] = known
    return {"files": sent}


def sync_once(
    *,
    keystore_dir: Path,
    client: HubClient,
    container: str,
    root_password: str,
    database: str,
    datadir: Path,
    attachments: Path,
    cursor_path: Path,
    force_base: bool = False,
) -> dict:
    dek = load_dek(keystore_dir)
    push_wraps(client, keystore_dir / "keystore.json")
    cursor = json.loads(cursor_path.read_text()) if cursor_path.is_file() else {}
    base = None
    if force_base or not cursor.get("haveBase"):
        dump = dump_database(container, root_password, database)
        base = push_base(client, dek, dump)
        cursor["haveBase"] = True
        cursor["anchor"] = {"file": base["binlogFile"], "pos": base["binlogPos"]}
    binlogs = push_binlogs(client, dek, datadir, cursor)
    files = push_attachments(client, dek, attachments, cursor)
    caught_up = binlogs["segments"] == 0
    status = {
        "paired": True,
        "connection": "connected",
        "lastSyncAt": _now(),
        "lagSeconds": 0 if caught_up else 5,
        "lastError": None,
        "warning": None,
        "segments": binlogs["segments"],
        "anchor": cursor.get("anchor"),
    }
    cursor_path.write_text(json.dumps(cursor, indent=2) + "\n")
    return status
