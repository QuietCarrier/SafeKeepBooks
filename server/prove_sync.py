#!/usr/bin/env python3
"""Stand up the hub and two simulated laptops and check replication, rsync, and revoke."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import textwrap
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from logicethos_hub import replica, service, volume  # noqa: E402

HUB = Path(os.environ.get("LOGICETHOS_HUB_ROOT", "/workspace/build/hub"))
LAB = Path(os.environ.get("LOGICETHOS_LAB_ROOT", "/workspace/build/laptops"))
IMAGE = replica.IMAGE


def say(message: str) -> None:
    print(f"\n== {message}", flush=True)


def docker(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    return replica.docker(*args, check=check)


def wait_until(label: str, predicate, timeout: int = 90):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = predicate()
        if last:
            return last
        time.sleep(1)
    raise SystemExit(f"Timed out waiting for {label}: {last!r}")


def start_laptop(pairing_path: Path, port: int) -> None:
    pairing = json.loads(pairing_path.read_text())
    customer_id = pairing["customerId"]
    work = LAB / customer_id
    if work.exists():
        subprocess.run(["sudo", "rm", "-rf", str(work)], check=True)
    certs = work / "certs"
    certs.mkdir(parents=True)
    (certs / "ca.pem").write_text(pairing["caPem"])
    (certs / "server.pem").write_text(pairing["serverCert"])
    (certs / "server.key").write_text(pairing["serverKey"])
    subprocess.run(["sudo", "chown", "-R", "999:999", str(certs)], check=True)
    subprocess.run(["sudo", "chmod", "755", str(certs)], check=True)
    subprocess.run(["sudo", "chmod", "644", str(certs / "server.key"), str(certs / "server.pem"), str(certs / "ca.pem")], check=True)
    replica.write_laptop_cnf(work / "laptop.cnf", port=port, server_id=pairing["serverId"])
    password = pairing["replicatorPassword"]
    (work / "init.sql").write_text(
        textwrap.dedent(
            f"""\
            CREATE USER 'replicator'@'127.0.0.1' IDENTIFIED BY '{password}' REQUIRE SSL;
            GRANT REPLICATION SLAVE, REPLICATION CLIENT, SELECT, LOCK TABLES, SHOW VIEW ON *.* TO 'replicator'@'127.0.0.1';
            CREATE DATABASE frontend CHARACTER SET utf8mb4;
            CREATE TABLE frontend.sync_probe (id INT PRIMARY KEY AUTO_INCREMENT, note VARCHAR(190));
            INSERT INTO frontend.sync_probe (note) VALUES ('{customer_id}-initial');
            CREATE DATABASE not_erp;
            CREATE TABLE not_erp.noise (id INT PRIMARY KEY AUTO_INCREMENT, note VARCHAR(64));
            """
        )
    )
    (work / "attachments").mkdir()
    (work / "attachments" / "welcome.txt").write_text(f"attachment for {customer_id}\n")
    (work / "datadir").mkdir()
    name = f"logicethos-laptop-{customer_id}"
    docker("rm", "-f", name, check=False)
    docker(
        "run",
        "-d",
        "--name",
        name,
        "--network",
        "host",
        "--memory",
        "512m",
        "-v",
        f"{work / 'datadir'}:/var/lib/mysql",
        "-v",
        f"{certs}:/certs:ro",
        "-v",
        f"{work / 'laptop.cnf'}:/etc/mysql/conf.d/zz-logicethos.cnf:ro",
        "-v",
        f"{work / 'init.sql'}:/docker-entrypoint-initdb.d/01-repl.sql:ro",
        "-e",
        "MARIADB_ROOT_PASSWORD=laptop-root",
        "-e",
        "MARIADB_MYSQL_LOCALHOST_USER=1",
        IMAGE,
    )
    replica.wait_for_sql(name, "laptop-root")
    (work / "mysql-port").write_text(str(port))


def insert(customer_id: str, note: str, database: str = "frontend") -> None:
    table = "sync_probe" if database == "frontend" else "noise"
    replica.sql(
        f"logicethos-laptop-{customer_id}",
        "laptop-root",
        f"INSERT INTO {database}.{table} (note) VALUES ('{note}');",
    )


def replica_notes(customer_id: str) -> str:
    secret = service.load_secret(HUB, customer_id)
    return replica.sql(
        replica.container_name(customer_id),
        secret["replicaRootPassword"],
        "SELECT note FROM frontend.sync_probe ORDER BY id;",
    )


def start_agent(pairing_path: Path) -> subprocess.Popen:
    pairing = json.loads(pairing_path.read_text())
    port = int((LAB / pairing["customerId"] / "mysql-port").read_text())
    status = LAB / pairing["customerId"] / "cloud-status.json"
    attachments = LAB / pairing["customerId"] / "attachments"
    return subprocess.Popen(
        [
            sys.executable,
            str(ROOT / "laptop_agent.py"),
            "--pairing",
            str(pairing_path),
            "--status",
            str(status),
            "--attachments",
            str(attachments),
            "--mysql-port",
            str(port),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )


def reconcile_until(customer_id: str, note: str, timeout: int = 60) -> str:
    def seen():
        service.reconcile_customer(HUB, customer_id)
        try:
            text = replica_notes(customer_id)
        except Exception:
            return ""
        return text if note in text else ""

    return wait_until(f"{customer_id} has {note}", seen, timeout)


def main() -> None:
    os.environ["LOGICETHOS_HUB_ROOT"] = str(HUB)
    for name in ("alpha", "beta"):
        replica.stop_container(f"logicethos-replica-{name}")
        replica.stop_container(f"logicethos-laptop-{name}")
    subprocess.run(["sudo", "pkill", "-f", f"sshd -f {HUB}/ssh/sshd_config"], check=False)
    say("init hub")
    if HUB.exists():
        for plain in HUB.glob("customers/*/plain"):
            try:
                volume.unmount_volume(plain)
            except Exception:
                pass
        subprocess.run(["sudo", "rm", "-rf", str(HUB)], check=True)
    service.init_hub(HUB)
    say("add alpha and beta")
    alpha_pair = LAB / "alpha.pair.json"
    beta_pair = LAB / "beta.pair.json"
    service.add_customer(HUB, "alpha", hub_host="127.0.0.1", out=alpha_pair)
    service.add_customer(HUB, "beta", hub_host="127.0.0.1", out=beta_pair)
    say("start two laptop databases")
    start_laptop(alpha_pair, 33061)
    start_laptop(beta_pair, 33062)
    say("open both outbound tunnels")
    alpha_agent = start_agent(alpha_pair)
    beta_agent = start_agent(beta_pair)
    try:
        say("bootstrap replication through the tunnels")
        reconcile_until("alpha", "alpha-initial", 120)
        reconcile_until("beta", "beta-initial", 120)
        alpha_status = service.reconcile_customer(HUB, "alpha")
        if str(alpha_status.get("masterPort")) != str(service.load_record(HUB, "alpha")["tunnelPort"]):
            raise SystemExit(f"Replica is not using the tunnel port: {alpha_status}")
        say("new alpha row replicates; beta is independent")
        insert("alpha", "alpha-live")
        insert("beta", "beta-live")
        reconcile_until("alpha", "alpha-live")
        reconcile_until("beta", "beta-live")
        say("database outside the ERP filter does not replicate")
        insert("alpha", "should-not-sync", database="not_erp")
        time.sleep(3)
        service.reconcile_customer(HUB, "alpha")
        secret = service.load_secret(HUB, "alpha")
        databases = replica.sql(replica.container_name("alpha"), secret["replicaRootPassword"], "SHOW DATABASES;")
        if "not_erp" in databases:
            raise SystemExit(f"Filtered database replicated:\n{databases}")
        say("disconnect alpha; a new row waits; beta still replicates")
        alpha_agent.terminate()
        alpha_agent.wait(timeout=10)
        wait_until("alpha tunnel down", lambda: not service.port_open(service.load_record(HUB, "alpha")["tunnelPort"]), 20)
        insert("alpha", "alpha-while-offline")
        insert("beta", "beta-while-alpha-offline")
        time.sleep(3)
        offline = replica_notes("alpha")
        if "alpha-while-offline" in offline:
            raise SystemExit("Alpha replicated while its tunnel was down")
        reconcile_until("beta", "beta-while-alpha-offline")
        say("alpha reconnects and catches up")
        alpha_agent = start_agent(alpha_pair)
        reconcile_until("alpha", "alpha-while-offline", 90)
        say("attachments arrived on the encrypted volume")
        welcome = HUB / "customers" / "alpha" / "plain" / "attachments" / "welcome.txt"
        wait_until("alpha attachment", lambda: welcome.is_file() and "alpha" in welcome.read_text(), 30)
        marker = "PLAINTEXT-MARKER-alpha"
        (LAB / "alpha" / "attachments" / "marker.txt").write_text(marker + "\n")
        # One explicit rsync via the agent loop.
        wait_until(
            "marker attachment",
            lambda: (HUB / "customers" / "alpha" / "plain" / "attachments" / "marker.txt").is_file(),
            30,
        )
        say("ciphertext does not contain the attachment marker")
        replica.stop_container(replica.container_name("alpha"))
        volume.unmount_volume(HUB / "customers" / "alpha" / "plain")
        if volume.ciphertext_contains(HUB / "customers" / "alpha" / "cipher", marker):
            raise SystemExit("Attachment marker was visible in ciphertext")
        volume.mount_volume(
            HUB / "customers" / "alpha" / "cipher",
            HUB / "customers" / "alpha" / "plain",
            _pass(HUB, "alpha"),
        )
        say("suspending alpha does not drop beta")
        service.suspend_customer(HUB, "alpha")
        denied = subprocess.run(
            [
                "ssh",
                "-i",
                str(LAB / "alpha" / ".tunnel-alpha" / "tunnel.key"),
                "-p",
                "2222",
                "-o",
                f"UserKnownHostsFile={LAB / 'alpha' / '.tunnel-alpha' / 'known_hosts'}",
                "-o",
                "BatchMode=yes",
                "le-alpha@127.0.0.1",
                "status",
            ],
            check=False,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=15,
        )
        if denied.returncode == 0:
            raise SystemExit(f"Suspended alpha can still connect:\n{denied.stdout}")
        beta_status = service.reconcile_customer(HUB, "beta")
        if beta_status.get("connection") not in {"connected", "replicating"}:
            raise SystemExit(f"Beta was affected by alpha's suspension: {beta_status}")
        say("shredding alpha's key leaves beta readable")
        service.remove_customer(HUB, "alpha", shred=True)
        try:
            volume.mount_volume(
                HUB / "customers" / "alpha" / "cipher",
                HUB / "customers" / "alpha" / "plain",
                _pass(HUB, "alpha"),
            )
            raise SystemExit("Shredded volume still mounted")
        except Exception as exc:
            print(f"alpha mount after shred failed, as intended: {exc}")
        beta_notes = replica_notes("beta")
        if "beta-while-alpha-offline" not in beta_notes:
            raise SystemExit(f"Beta data missing after alpha was shredded:\n{beta_notes}")
        cloud = json.loads((LAB / "beta" / "cloud-status.json").read_text())
        print(json.dumps({"betaCloud": cloud, "betaNotes": beta_notes.splitlines()}, indent=2))
        print("\nPROOF_OK")
    finally:
        for proc in (alpha_agent, beta_agent):
            if proc.poll() is None:
                proc.terminate()


def _pass(hub: Path, customer_id: str) -> Path:
    secret = service.load_secret(hub, customer_id)
    path = hub / "customers" / customer_id / "volume.pass"
    path.write_text(secret["volumePassphrase"])
    os.chmod(path, 0o600)
    return path


if __name__ == "__main__":
    main()
