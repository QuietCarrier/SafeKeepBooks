#!/usr/bin/env python3
"""Site setup, backup and migration for the Logic Ethos appliance.

Process supervision (MariaDB, Valkey, gunicorn, nginx) lives in entrypoint.sh.
This module owns the Frappe commands and the JSON status files the desktop
shell reads. Passwords stay in mode-600 files under /data/secrets.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import render_config

BENCH = Path(os.environ.get("LOGICETHOS_BENCH", "/home/frappe/frappe-bench"))
VERSION_FILE = Path(os.environ.get("LOGICETHOS_VERSION_FILE", "/opt/logicethos/VERSION"))
BAKED_SITES = Path(os.environ.get("LOGICETHOS_BAKED_SITES", "/opt/logicethos/baked-sites"))
GROUP_RE = re.compile(r"^(\d{8}_\d{6})-")
IDENT_RE = re.compile(r"^[A-Za-z0-9_]+$")


def utcnow() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}")
    tmp.write_text(json.dumps(payload, indent=2) + "\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def read_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    try:
        return json.loads(path.read_text() or "{}")
    except json.JSONDecodeError:
        return {}


def parse_kv(text: str) -> dict:
    found = {}
    for line in text.splitlines():
        if not line.strip() or line.strip().startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        found[key.strip()] = value.strip()
    return found


def release_identity(kv: dict) -> str:
    """Identity ignores the build timestamp so a rebuild of the same release does not migrate."""
    return "|".join([kv.get("edition", ""), kv.get("erpnext", ""), kv.get("frappe", "")])


def migration_action(site_exists: bool, marker: str | None, current: str) -> str:
    if not site_exists:
        return "none"
    if not marker:
        return "migrate"
    if marker.strip() != current.strip():
        return "migrate"
    return "none"


def bench_env(extra: dict | None = None) -> dict:
    env = os.environ.copy()
    env["HOME"] = "/home/frappe"
    env["USER"] = "frappe"
    env["LOGNAME"] = "frappe"
    env["LANG"] = "C.UTF-8"
    env["LC_ALL"] = "C.UTF-8"
    env["FRAPPE_BENCH_ROOT"] = str(BENCH)
    env["MALLOC_ARENA_MAX"] = "2"
    env["PATH"] = (
        "/home/frappe/.nvm/current/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
    )
    if extra:
        env.update({key: str(value) for key, value in extra.items()})
    return env


def run_cmd(
    cmd: list[str],
    log_path: Path,
    *,
    redacted: bool = False,
    extra_env: dict | None = None,
    cwd: Path | None = None,
) -> None:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    display = (cmd[0] + " [arguments redacted]") if redacted else " ".join(cmd)
    with log_path.open("ab") as handle:
        handle.write(f"\n---- {utcnow()} {display}\n".encode())
        completed = subprocess.run(
            cmd,
            cwd=str(cwd or BENCH),
            env=bench_env(extra_env),
            stdout=handle,
            stderr=subprocess.STDOUT,
        )
    if completed.returncode != 0:
        detail = ""
        try:
            lines = [line.strip() for line in log_path.read_text(errors="replace").splitlines() if line.strip()]
            detail = lines[-1][:300] if lines else ""
        except OSError:
            detail = ""
        if detail:
            detail = f" {detail}."
        raise RuntimeError(f"Command failed ({completed.returncode}): {display}.{detail} See {log_path}")


def sql_quote(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "''")


def ident(name: str) -> str:
    if not IDENT_RE.fullmatch(name or ""):
        raise ValueError(f"Refusing unsafe SQL identifier {name!r}")
    return name


def write_state(data: Path, phase: str, message: str = "") -> None:
    version = parse_kv(VERSION_FILE.read_text()) if VERSION_FILE.is_file() else {}
    current = read_json(data / "state.json")
    payload = {
        "phase": phase,
        "message": (message or "")[:800],
        "updatedAt": utcnow(),
        "version": version.get("erpnext", current.get("version")),
        "frappe": version.get("frappe", current.get("frappe")),
        "edition": version.get("edition", current.get("edition")),
    }
    atomic_write_json(data / "state.json", payload)


def touch_state(data: Path) -> None:
    current = read_json(data / "state.json")
    if not current:
        write_state(data, "starting", "Starting")
        return
    current["updatedAt"] = utcnow()
    atomic_write_json(data / "state.json", current)


def prepare_sites(data: Path, sites: Path) -> None:
    sites.mkdir(parents=True, exist_ok=True)
    (data / "logs").mkdir(parents=True, exist_ok=True)
    link_bench_dir(BENCH / "sites", sites)
    link_bench_dir(BENCH / "logs", data / "logs")
    if BAKED_SITES.is_dir():
        for name in ("apps.json", "apps.txt"):
            source = BAKED_SITES / name
            if source.is_file():
                shutil.copyfile(source, sites / name)
    assets = sites / "assets"
    baked_assets = BENCH / "assets"
    if baked_assets.is_dir():
        if assets.is_symlink() or assets.is_file():
            assets.unlink()
        elif assets.is_dir():
            shutil.rmtree(assets)
        assets.symlink_to(baked_assets)
    apps_dir = BENCH / "apps"
    if apps_dir.is_dir():
        names = [
            entry.name
            for entry in sorted(apps_dir.iterdir())
            if entry.is_dir() and entry.name not in {"__pycache__"} and not entry.name.startswith(".")
        ]
        ordered = ["frappe"] + [name for name in names if name != "frappe"]
        (sites / "apps.txt").write_text("\n".join(ordered) + "\n")


def link_bench_dir(link_path: Path, data_path: Path) -> None:
    """Point the bench path at the data volume unless a bind mount already did."""
    data_path.mkdir(parents=True, exist_ok=True)
    if link_path.is_symlink():
        if link_path.resolve() == data_path.resolve():
            return
        link_path.unlink()
    elif link_path.exists():
        same = False
        try:
            same = os.path.samestat(link_path.stat(), data_path.stat())
        except FileNotFoundError:
            same = False
        if same:
            return
        if link_path.is_dir():
            shutil.rmtree(link_path)
        else:
            link_path.unlink()
    link_path.symlink_to(data_path)


def site_config_path(sites: Path, site: str) -> Path:
    return sites / site / "site_config.json"


def mariadb_exec(data: Path, sql: str) -> None:
    subprocess.run(
        ["mariadb", f"--defaults-extra-file={data / 'secrets' / 'client.cnf'}", "-e", sql],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


def ensure_tcp_db_user(data: Path, sites: Path, site: str) -> None:
    cfg = json.loads(site_config_path(sites, site).read_text())
    db_name = ident(cfg["db_name"])
    db_user = ident(cfg.get("db_user") or cfg["db_name"])
    password = sql_quote(cfg["db_password"])
    mariadb_exec(
        data,
        " ".join(
            [
                f"CREATE USER IF NOT EXISTS '{db_user}'@'127.0.0.1' IDENTIFIED BY '{password}';",
                f"ALTER USER '{db_user}'@'127.0.0.1' IDENTIFIED BY '{password}';",
                f"GRANT ALL PRIVILEGES ON `{db_name}`.* TO '{db_user}'@'127.0.0.1';",
                "FLUSH PRIVILEGES;",
            ]
        ),
    )


def cleanup_partial_site(data: Path, sites: Path, site: str) -> None:
    """Drop a half-created site so the form can be submitted again."""
    names = []
    cfg_path = site_config_path(sites, site)
    if cfg_path.is_file():
        try:
            names.append(ident(json.loads(cfg_path.read_text()).get("db_name") or ""))
        except (json.JSONDecodeError, ValueError):
            pass
    predictable = site.replace("-", "_")
    if IDENT_RE.fullmatch(predictable):
        names.append(predictable)
    statements = []
    for name in dict.fromkeys(n for n in names if n):
        statements.append(f"DROP DATABASE IF EXISTS `{name}`;")
        for host in ("127.0.0.1", "localhost", "%"):
            statements.append(f"DROP USER IF EXISTS '{name}'@'{host}';")
    if statements:
        try:
            mariadb_exec(data, " ".join(statements))
        except subprocess.CalledProcessError:
            pass
    site_dir = sites / site
    if site_dir.exists():
        shutil.rmtree(site_dir)


def apply_admin_profile(sites: Path, site: str, edition: dict, full_name: str, email: str, password: str) -> None:
    site_cfg = site_config_path(sites, site)
    cfg = json.loads(site_cfg.read_text())
    cfg["developer_mode"] = 0
    ports = read_json(Path(os.environ.get("LOGICETHOS_DATA", "/data")) / "generated" / "ports.json")
    if ports.get("webUrl"):
        cfg["host_name"] = ports["webUrl"]
    site_cfg.write_text(json.dumps(cfg, indent=2) + "\n")
    # Frappe logs in by the User document name. For everyone except the
    # built-in Administrator, that name is the email address. Changing
    # Administrator.email does not create a login for that address.
    profile = {
        "fullName": full_name,
        "email": email,
        "password": password,
        "country": edition.get("site", {}).get("country", "United Kingdom"),
        "timeZone": edition.get("site", {}).get("timeZone", "Europe/London"),
        "language": edition.get("site", {}).get("language", "en"),
    }
    script = r"""
import json, os
import frappe
from frappe.utils.password import update_password

frappe.init(site=os.environ["LOGICETHOS_SITE"], sites_path=os.environ["LOGICETHOS_SITES"])
frappe.connect()
frappe.set_user("Administrator")
profile = json.loads(os.environ["LOGICETHOS_PROFILE"])
email = str(profile["email"]).strip().lower()
password = str(profile["password"])
full_name = str(profile.get("fullName") or "Administrator").strip() or "Administrator"
if not email or not password:
    raise SystemExit("missing login")

roles = ["System Manager"]
admin = frappe.get_doc("User", "Administrator")
for row in admin.roles:
    if row.role and row.role not in roles:
        roles.append(row.role)
if (admin.email or "").strip().lower() == email:
    admin.email = "admin@example.com"
    admin.flags.no_welcome_mail = True
    admin.save(ignore_permissions=True)
if frappe.db.exists("User", email):
    user = frappe.get_doc("User", email)
    user.enabled = 1
    user.user_type = "System User"
    user.send_welcome_email = 0
    user.first_name = full_name
    held = {row.role for row in user.roles}
    for role in roles:
        if role not in held:
            user.append("roles", {"role": role})
    user.flags.no_welcome_mail = True
    user.save(ignore_permissions=True)
else:
    user = frappe.get_doc({
        "doctype": "User",
        "email": email,
        "first_name": full_name,
        "enabled": 1,
        "user_type": "System User",
        "send_welcome_email": 0,
        "roles": [{"role": role} for role in roles],
    })
    user.flags.no_welcome_mail = True
    user.insert(ignore_permissions=True)
update_password(email, password)
update_password("Administrator", password)
try:
    frappe.db.set_single_value("System Settings", "country", profile["country"])
    frappe.db.set_single_value("System Settings", "time_zone", profile["timeZone"])
    frappe.db.set_single_value("System Settings", "language", profile["language"])
except Exception as exc:
    print("system settings not updated:", exc)
frappe.db.commit()
print("administrator-updated")
print("login-id", email)
"""
    env = {
        "LOGICETHOS_SITE": site,
        "LOGICETHOS_SITES": str(sites),
        "LOGICETHOS_PROFILE": json.dumps(profile),
    }
    log_path = Path(os.environ.get("LOGICETHOS_DATA", "/data")) / "logs" / "setup.log"
    # Frappe file logs are opened at ../logs relative to the process cwd.
    # Bench commands expect that cwd to be the sites directory.
    run_cmd(
        [str(BENCH / "env" / "bin" / "python"), "-c", script],
        log_path,
        redacted=True,
        extra_env=env,
        cwd=sites,
    )


def current_identity() -> str:
    if not VERSION_FILE.is_file():
        return "||"
    return release_identity(parse_kv(VERSION_FILE.read_text()))


def write_marker(data: Path) -> None:
    (data / "secrets").mkdir(parents=True, exist_ok=True)
    (data / "release-marker").write_text(current_identity() + "\n")


def run_setup(data: Path, sites: Path, edition_path: Path) -> None:
    lock = data / "setup.lock"
    try:
        lock.mkdir()
    except FileExistsError:
        raise SystemExit("Setup is already running")
    try:
        failed = data / "setup-failed"
        if failed.exists():
            failed.unlink()
        write_state(
            data,
            "creating-site",
            "Create ERPNext administrator. This takes a few minutes and only happens once.",
        )
        request_path = data / "setup-request.json"
        if not request_path.is_file():
            raise RuntimeError("Missing setup request")
        request = json.loads(request_path.read_text())
        request_path.unlink()
        full_name = str(request.get("fullName") or "").strip()
        email = str(request.get("email") or "").strip()
        password = str(request.get("password") or "")
        if not full_name:
            raise RuntimeError("Enter your name")
        if "@" not in email or email.startswith("@") or email.endswith("@"):
            raise RuntimeError("Enter a valid email address")
        if len(password) < 8:
            raise RuntimeError("Password must be at least 8 characters")
        edition = json.loads(edition_path.read_text())
        site = edition.get("site", {}).get("name") or "frontend"
        root_password = (data / "secrets" / "mariadb-root-password").read_text().strip()
        client = data / "secrets" / "client.cnf"
        env_ports = read_json(data / "generated" / "ports.json")
        db_port = None
        # MARIADB port is in the rendered common config.
        common = read_json(sites / "common_site_config.json")
        db_port = str(common.get("db_port") or "")
        if not db_port:
            raise RuntimeError("MariaDB port is not configured")
        prepare_sites(data, sites)
        if not (sites / "apps.txt").is_file():
            raise RuntimeError("sites/apps.txt was not written. bench cannot see the installed apps.")
        cleanup_partial_site(data, sites, site)
        log_path = data / "logs" / "setup.log"
        run_cmd(
            [
                "bench",
                "new-site",
                site,
                "--db-name",
                site.replace("-", "_"),
                "--db-host",
                "127.0.0.1",
                "--db-port",
                db_port,
                "--db-root-username",
                "root",
                "--db-root-password",
                root_password,
                "--admin-password",
                password,
                "--mariadb-user-host-login-scope",
                "%",
                "--set-default",
                "--install-app",
                "erpnext",
                "--force",
            ],
            log_path,
            redacted=True,
        )
        ensure_tcp_db_user(data, sites, site)
        apply_admin_profile(sites, site, edition, full_name, email, password)
        (sites / "currentsite.txt").write_text(site + "\n")
        write_marker(data)
        # new-site can rewrite common_site_config; put our ports and redis URLs back.
        override = render_config.load_json(data / "runtime-override.json")
        bundle = render_config.build_runtime_config(edition, data, override)
        render_config.write_runtime_files(bundle, data, sites)
        del client
    except Exception as exc:
        message = str(exc)
        (data / "setup-failed").write_text(message)
        write_state(data, "error", message)
        try:
            edition = json.loads(edition_path.read_text())
            cleanup_partial_site(data, sites, edition.get("site", {}).get("name") or "frontend")
        except Exception:
            pass
        raise
    finally:
        lock.rmdir()


def backup_dir(sites: Path, site: str) -> Path:
    return sites / site / "private" / "backups"


def grouped_backups(folder: Path) -> dict[str, list[Path]]:
    groups: dict[str, list[Path]] = {}
    if not folder.is_dir():
        return groups
    for path in folder.iterdir():
        if not path.is_file():
            continue
        match = GROUP_RE.match(path.name)
        key = match.group(1) if match else path.name
        groups.setdefault(key, []).append(path)
    return groups


def newest_database_backup(folder: Path) -> Path | None:
    groups = grouped_backups(folder)
    newest = None
    newest_mtime = -1.0
    for paths in groups.values():
        databases = [path for path in paths if "database" in path.name]
        if not databases:
            continue
        mtime = max(path.stat().st_mtime for path in databases)
        if mtime > newest_mtime:
            newest_mtime = mtime
            newest = databases[0]
    return newest


def prune_backups(folder: Path, keep: int) -> None:
    keep = max(int(keep), 1)
    groups = grouped_backups(folder)
    ranked = []
    for key, paths in groups.items():
        mtime = max(path.stat().st_mtime for path in paths)
        ranked.append((mtime, key, paths))
    ranked.sort(reverse=True)
    for _, _, paths in ranked[keep:]:
        for path in paths:
            path.unlink(missing_ok=True)


def write_backup_status(path: Path, **fields) -> None:
    current = read_json(path)
    current.update(fields)
    current["updatedAt"] = utcnow()
    atomic_write_json(path, current)


def seed_backup_status(data: Path, sites: Path, site: str) -> None:
    status_path = data / "backup-status.json"
    lock = data / "backup.lock"
    status = read_json(status_path)
    if status.get("running") and not lock.exists():
        status["running"] = False
        if not status.get("lastError"):
            status["lastError"] = "The last backup was interrupted."
        status["updatedAt"] = utcnow()
        atomic_write_json(status_path, status)
        status = read_json(status_path)
    if status.get("lastBackupAt"):
        return
    newest = newest_database_backup(backup_dir(sites, site))
    if not newest:
        write_backup_status(
            status_path,
            provider="local",
            lastBackupAt=None,
            lastBackupPath=None,
            lastError=status.get("lastError"),
            running=False,
        )
        return
    when = datetime.fromtimestamp(newest.stat().st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    write_backup_status(
        status_path,
        provider="local",
        lastBackupAt=when,
        lastBackupPath=str(newest),
        lastError=None,
        running=False,
    )


def run_backup(data: Path, sites: Path, site: str, keep: int) -> None:
    lock = data / "backup.lock"
    status_path = data / "backup-status.json"
    try:
        lock.mkdir()
    except FileExistsError:
        raise SystemExit("A backup is already running")
    previous = read_json(status_path)
    try:
        write_backup_status(
            status_path,
            provider="local",
            lastBackupAt=previous.get("lastBackupAt"),
            lastBackupPath=previous.get("lastBackupPath"),
            lastError=None,
            running=True,
        )
        run_cmd(
            ["bench", "--site", site, "backup", "--with-files"],
            data / "logs" / "backup.log",
        )
        prune_backups(backup_dir(sites, site), keep)
        newest = newest_database_backup(backup_dir(sites, site))
        write_backup_status(
            status_path,
            provider="local",
            lastBackupAt=utcnow(),
            lastBackupPath=str(newest) if newest else None,
            lastError=None,
            running=False,
        )
    except Exception as exc:
        write_backup_status(
            status_path,
            provider="local",
            lastBackupAt=previous.get("lastBackupAt"),
            lastBackupPath=previous.get("lastBackupPath"),
            lastError=str(exc)[:800],
            running=False,
        )
        raise
    finally:
        lock.rmdir()


def run_migrate_if_needed(data: Path, sites: Path, site: str, keep: int) -> str:
    site_exists = site_config_path(sites, site).is_file()
    marker = (data / "release-marker").read_text() if (data / "release-marker").is_file() else None
    action = migration_action(site_exists, marker, current_identity())
    if action == "none":
        return "none"
    write_state(data, "migrating", "Updating your company data. A backup is taken first.")
    try:
        run_backup(data, sites, site, keep)
        run_cmd(["bench", "--site", site, "migrate"], data / "logs" / "migrate.log")
        write_marker(data)
    except Exception as exc:
        write_state(data, "error", f"Update failed. Your previous backup is still in the data folder. {exc}")
        raise
    return "migrated"


def main() -> None:
    parser = argparse.ArgumentParser(description="Logic Ethos appliance commands")
    parser.add_argument("--data", default=os.environ.get("LOGICETHOS_DATA", "/data"))
    parser.add_argument("--sites", default=None)
    parser.add_argument("--edition", default="/opt/logicethos/edition.json")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("render")
    sub.add_parser("prepare-sites")
    sub.add_parser("setup")
    sub.add_parser("backup")
    sub.add_parser("migrate-if-needed")
    sub.add_parser("seed-backup")
    sub.add_parser("touch-state")
    state = sub.add_parser("write-state")
    state.add_argument("--phase", required=True)
    state.add_argument("--message", default="")

    args = parser.parse_args()
    data = Path(args.data)
    sites = Path(args.sites) if args.sites else data / "sites"
    edition = json.loads(Path(args.edition).read_text()) if Path(args.edition).is_file() else {}
    site = (edition.get("site") or {}).get("name") or "frontend"
    keep = int(((edition.get("backup") or {}).get("keep")) or 7)

    if args.cmd == "render":
        override = render_config.load_json(data / "runtime-override.json")
        bundle = render_config.build_runtime_config(edition, data, override)
        render_config.write_runtime_files(bundle, data, sites)
        sys.stdout.write(render_config.shell_exports(bundle["env"]))
        return
    if args.cmd == "prepare-sites":
        prepare_sites(data, sites)
        return
    if args.cmd == "write-state":
        write_state(data, args.phase, args.message)
        return
    if args.cmd == "touch-state":
        touch_state(data)
        return
    if args.cmd == "setup":
        run_setup(data, sites, Path(args.edition))
        return
    if args.cmd == "backup":
        run_backup(data, sites, site, keep)
        return
    if args.cmd == "seed-backup":
        seed_backup_status(data, sites, site)
        return
    if args.cmd == "migrate-if-needed":
        print(run_migrate_if_needed(data, sites, site, keep))
        return
    raise SystemExit(f"Unknown command {args.cmd}")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
