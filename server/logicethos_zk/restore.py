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
    work.mkdir(parents=True, exist_ok=True)
    for name, parts in files.items():
        out = work / name
        out.parent.mkdir(parents=True, exist_ok=True)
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


def download_restore(client: HubClient, dek: bytes, work: Path, attachments_dir: Path, on_step=None) -> dict:
    """Decrypt the newest backup, every binlog segment, and the attachments onto this computer."""
    work.mkdir(parents=True, exist_ok=True)
    if on_step:
        on_step("base", "active", "Fetching the company backup")
    header, dump = latest_base(client, dek)
    dump_path = work / "database.sql"
    dump_path.write_bytes(dump)
    if on_step:
        on_step("base", "done", f"{len(dump)} bytes")
    if on_step:
        on_step("binlog", "active", "Fetching database history")
    rebuilt = rebuild_binlogs(client, dek, work / "binlogs")
    if on_step:
        on_step("binlog", "done", f"{len(rebuilt)} file{'s' if len(rebuilt) != 1 else ''}")
    attachments_dir.mkdir(parents=True, exist_ok=True)
    if on_step:
        on_step("files", "active", "Fetching attachments")
    manifests = client.list("manifest")
    restored = []
    if manifests:
        newest = sorted(manifests, key=lambda item: item["uploadedAt"])[-1]
        _, body = open_record(dek, "manifest", client.get(newest["sha256"]))
        entries = json.loads(body.decode())
        for index, entry in enumerate(entries, start=1):
            _, data = open_record(dek, "attach", client.get(entry["blob"]))
            target = attachments_dir / entry["path"]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            restored.append(entry["path"])
            if on_step:
                on_step("files", "active", f"{index} of {len(entries)}")
    if on_step:
        on_step("files", "done", f"{len(restored)} file{'s' if len(restored) != 1 else ''}")
    return {"header": header, "dump": dump_path, "binlogs": rebuilt, "attachments": restored}


def apply_downloaded(container: str, root_password: str, downloaded: dict) -> None:
    _docker_exec(container, root_password, downloaded["dump"].read_bytes())
    header = downloaded["header"]
    anchor_file = header["binlogFile"]
    anchor_pos = int(header["binlogPos"])
    for name in sorted(downloaded["binlogs"]):
        if name < anchor_file:
            continue
        start = anchor_pos if name == anchor_file else 4
        replay_binlog(container, root_password, downloaded["binlogs"][name], start)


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
