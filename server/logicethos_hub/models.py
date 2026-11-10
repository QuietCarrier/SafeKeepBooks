"""Customer records and the offline-retention warning."""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

CUSTOMER_RE = re.compile(r"^[a-z][a-z0-9-]{0,20}$")
BINLOG_RETENTION_DAYS = 14
WARN_OFFLINE_DAYS = 12


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    text = value.replace("Z", "+00:00")
    return datetime.fromisoformat(text)


def iso(moment: datetime | None) -> str | None:
    if moment is None:
        return None
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def check_customer_id(customer_id: str) -> str:
    if not CUSTOMER_RE.fullmatch(customer_id or ""):
        raise ValueError("Customer id must be a short lowercase name, for example 'harbour'")
    return customer_id


def offline_warning(
    last_seen: datetime | None,
    *,
    now: datetime | None = None,
    connected: bool = False,
    retention_days: int = BINLOG_RETENTION_DAYS,
    warn_days: int = WARN_OFFLINE_DAYS,
) -> str | None:
    """Warn before the laptop's binlogs expire and the hub can no longer catch up."""
    if connected or last_seen is None:
        return None
    moment = now or utcnow()
    absent_days = (moment - last_seen).total_seconds() / 86400
    if absent_days < warn_days:
        return None
    whole = int(absent_days)
    return (
        f"This laptop has been offline for {whole} days. "
        f"The hub can only catch up {retention_days} days of database history."
    )


def atomic_write(path: Path, text: str, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}")
    tmp.write_text(text)
    os.chmod(tmp, mode)
    os.replace(tmp, path)
    os.chmod(path, mode)


def read_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    return json.loads(path.read_text() or "{}")


def write_json(path: Path, payload: dict, mode: int = 0o644) -> None:
    atomic_write(path, json.dumps(payload, indent=2) + "\n", mode)
