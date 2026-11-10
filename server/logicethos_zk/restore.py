"""Restore a laptop from ciphertext using only the recovery phrase or a YubiKey."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from .client import HubClient, open_record
from .keystore import recover_dek_with_phrase


def _docker_exec(container: str, root_password: str, sql: bytes) -> None:
    result = subprocess.run(
        ["sudo", "docker", "exec", "-i", container, "mariadb", f"-p{root_password}"],
        input=sql,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.decode()[-800:])


def latest_base(client: HubClient, dek: bytes) -> tuple[dict, bytes]:
    objects = client.list("base")
    if not objects:
        raise RuntimeError("No encrypted base backup is on the hub")
    newest = sorted(objects, key=lambda item: item["uploadedAt"])[-1]
    header, body = open_record(dek, "base", client.get(newest["sha256"]))
    return header, body


def rebuild_binlogs(client: HubClient, dek: bytes, work: Path) -> dict[str, Path]:
    files: dict[str, dict[int, bytes]] = {}
    for item in client.list("binlog"):
        header, body = open_record(dek, "binlog", client.get(item["sha256"]))
        files.setdefault(header["file"], {})[int(header["start"])] = body
    paths = {}
    for name, parts in files.items():
        out = work / name
        with out.open("wb") as handle:
            for start in sorted(parts):
                handle.write(parts[start])
        paths[name] = out
    return paths


def replay_binlog(container: str, root_password: str, path: Path, start_position: int) -> None:
    replay = subprocess.run(
        [
            "sudo",
            "docker",
            "run",
            "--rm",
            "--network",
            "host",
            "-v",
            f"{path.parent}:/logs:ro",
            "mariadb:11.8",
            "mariadb-binlog",
            "--start-position",
            str(start_position),
            f"/logs/{path.name}",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if replay.returncode != 0:
        raise RuntimeError(replay.stderr.decode()[-800:])
    if not replay.stdout.strip():
        return
    _docker_exec(container, root_password, replay.stdout)


def restore_with_phrase(
    *,
    phrase: str,
    keystore: dict,
    client: HubClient,
    container: str,
    root_password: str,
    work: Path,
    attachments_dir: Path,
) -> dict:
    dek = recover_dek_with_phrase(keystore, phrase)
    work.mkdir(parents=True, exist_ok=True)
    header, dump = latest_base(client, dek)
    _docker_exec(container, root_password, dump)
    rebuilt = rebuild_binlogs(client, dek, work)
    anchor_file = header["binlogFile"]
    anchor_pos = int(header["binlogPos"])
    for name in sorted(rebuilt):
        if name < anchor_file:
            continue
        start = anchor_pos if name == anchor_file else 4
        replay_binlog(container, root_password, rebuilt[name], start)
    attachments_dir.mkdir(parents=True, exist_ok=True)
    manifests = client.list("manifest")
    restored = []
    if manifests:
        newest = sorted(manifests, key=lambda item: item["uploadedAt"])[-1]
        _, body = open_record(dek, "manifest", client.get(newest["sha256"]))
        for entry in json.loads(body.decode()):
            _, data = open_record(dek, "attach", client.get(entry["blob"]))
            target = attachments_dir / entry["path"]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            restored.append(entry["path"])
    return {"binlogFile": anchor_file, "binlogPos": anchor_pos, "attachments": restored}
