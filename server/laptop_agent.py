#!/usr/bin/env python3
"""Outbound tunnel, attachment rsync, and cloud status for one laptop.

The laptop dials the hub. Nothing on the customer network accepts a connection.
The hub's MariaDB replica reaches this laptop's MariaDB through the reverse
forward created here. The same SSH key pushes attachments with rsync.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from logicethos_hub.models import BINLOG_RETENTION_DAYS, WARN_OFFLINE_DAYS, offline_warning, parse_time


def write_status(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def materialise(pairing: dict, directory: Path) -> tuple[Path, Path]:
    directory.mkdir(parents=True, exist_ok=True)
    key = directory / "tunnel.key"
    key.write_text(pairing["sshPrivateKey"])
    os.chmod(key, 0o600)
    known = directory / "known_hosts"
    known.write_text(pairing["knownHosts"] + "\n")
    return key, known


def ssh_opts(pairing: dict, key: Path, known: Path) -> list[str]:
    return [
        "ssh",
        "-i",
        str(key),
        "-p",
        str(pairing["hubPort"]),
        "-o",
        f"UserKnownHostsFile={known}",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "BatchMode=yes",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ServerAliveInterval=10",
    ]


def ssh_base(pairing: dict, key: Path, known: Path) -> list[str]:
    return ssh_opts(pairing, key, known) + [f"{pairing['hubUser']}@{pairing['hubHost']}"]


def start_tunnel(pairing: dict, key: Path, known: Path, mysql_port: int) -> subprocess.Popen:
    command = ssh_base(pairing, key, known) + [
        "-N",
        "-R",
        f"127.0.0.1:{pairing['tunnelListenPort']}:127.0.0.1:{mysql_port}",
    ]
    return subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def fetch_status(pairing: dict, key: Path, known: Path) -> dict:
    result = subprocess.run(
        ssh_base(pairing, key, known) + ["status"],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        timeout=20,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stdout.strip() or "status command failed")
    return json.loads(result.stdout or "{}")


def sync_attachments(pairing: dict, key: Path, known: Path, attachments: Path) -> None:
    if not attachments.is_dir():
        return
    remote = " ".join(ssh_opts(pairing, key, known))
    subprocess.run(
        ["rsync", "-a", "--delete", "-e", remote, f"{attachments}/", f"{pairing['hubUser']}@{pairing['hubHost']}:."],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


def build_local_status(pairing: dict, *, connection: str, remote: dict | None, error: str | None, synced: str | None) -> dict:
    last_sync = (remote or {}).get("lastSeen") or synced
    warning = (remote or {}).get("warning")
    if connection != "connected":
        warning = offline_warning(
            parse_time(last_sync),
            connected=False,
            retention_days=int(pairing.get("binlogRetentionDays") or BINLOG_RETENTION_DAYS),
            warn_days=int(pairing.get("warnOfflineDays") or WARN_OFFLINE_DAYS),
        ) or warning
    lag = (remote or {}).get("lagSeconds")
    return {
        "paired": True,
        "customerId": pairing["customerId"],
        "connection": connection,
        "lastSyncAt": last_sync,
        "lagSeconds": lag,
        "lastError": error or (remote or {}).get("lastError"),
        "warning": warning,
        "attachmentsSyncedAt": synced,
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def run_once(pairing: dict, key: Path, known: Path, attachments: Path, tunnel: subprocess.Popen | None) -> dict:
    if tunnel is None or tunnel.poll() is not None:
        return build_local_status(pairing, connection="offline", remote=None, error="Tunnel is not running", synced=None)
    try:
        sync_attachments(pairing, key, known, attachments)
        synced = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except subprocess.CalledProcessError as exc:
        synced = None
        remote = {}
        try:
            remote = fetch_status(pairing, key, known)
        except Exception:
            pass
        return build_local_status(pairing, connection="connected", remote=remote, error=(exc.stdout or "rsync failed")[-400:], synced=synced)
    remote = fetch_status(pairing, key, known)
    connection = remote.get("connection") or "connected"
    return build_local_status(pairing, connection=connection, remote=remote, error=None, synced=synced)


def main() -> None:
    raise SystemExit(
        "laptop_agent.py is retired. It published a plaintext database through a reverse tunnel. "
        "The hub is zero-knowledge: use server/zk_agent.py for status and server/prove_zk.py for the encrypted push."
    )
    return
    parser = argparse.ArgumentParser(description="Logic Ethos laptop sync connector")
    parser.add_argument("--pairing", required=True)
    parser.add_argument("--status", required=True)
    parser.add_argument("--attachments", required=True)
    parser.add_argument("--mysql-port", type=int, default=18422)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--interval", type=float, default=5)
    args = parser.parse_args()
    pairing = json.loads(Path(args.pairing).read_text())
    work = Path(args.pairing).resolve().parent / f".tunnel-{pairing['customerId']}"
    key, known = materialise(pairing, work)
    status_path = Path(args.status)
    attachments = Path(args.attachments)
    tunnel = start_tunnel(pairing, key, known, args.mysql_port)
    time.sleep(0.8)
    stopping = False

    def stop(_signum=None, _frame=None) -> None:
        nonlocal stopping
        stopping = True
        if tunnel.poll() is None:
            tunnel.send_signal(signal.SIGTERM)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        while not stopping:
            payload = run_once(pairing, key, known, attachments, tunnel)
            write_status(status_path, payload)
            if args.once:
                break
            time.sleep(args.interval)
    finally:
        if tunnel.poll() is None:
            tunnel.terminate()


if __name__ == "__main__":
    main()
