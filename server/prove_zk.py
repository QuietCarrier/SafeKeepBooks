#!/usr/bin/env python3
"""Two customers push ciphertext. The hub cannot read it. A phrase restores a third database."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from logicethos_zk.access import add_customer, init_transport  # noqa: E402
from logicethos_zk.client import SshHubClient, sync_once  # noqa: E402
from logicethos_zk.keystore import confirm_ceremony, quiz, recover_dek_with_phrase, start_ceremony  # noqa: E402
from logicethos_zk.restore import restore_with_phrase  # noqa: E402
from logicethos_zk.store import plaintext_leaks  # noqa: E402

HUB = Path(os.environ.get("LOGICETHOS_HUB_ROOT", "/workspace/build/zk-hub"))
LAB = Path(os.environ.get("LOGICETHOS_LAB_ROOT", "/workspace/build/zk-laptops"))
IMAGE = "mariadb:11.8"
MARKER = "ZK-SECRET-ALPHA-ROW"


def say(message: str) -> None:
    print(f"\n== {message}", flush=True)


def docker(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(["sudo", "docker", *args], check=False, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if check and result.returncode != 0:
        raise RuntimeError(result.stdout[-800:])
    return result


def write_cnf(path: Path, port: int, server_id: int) -> None:
    path.write_text(
        textwrap.dedent(
            f"""\
            [mysqld]
            bind-address = 127.0.0.1
            port = {port}
            server-id = {server_id}
            log-bin
            log-basename = laptop
            binlog-format = ROW
            sync-binlog = 1
            innodb-flush-log-at-trx-commit = 1
            binlog-expire-logs-seconds = 1209600
            character-set-server = utf8mb4
            collation-server = utf8mb4_unicode_ci
            """
        )
    )


def start_db(name: str, port: int, server_id: int, work: Path, init_sql: str) -> None:
    if work.exists():
        subprocess.run(["sudo", "rm", "-rf", str(work)], check=True)
    work.mkdir(parents=True)
    (work / "datadir").mkdir()
    (work / "attachments").mkdir()
    write_cnf(work / "my.cnf", port, server_id)
    (work / "init.sql").write_text(init_sql)
    docker("rm", "-f", name, check=False)
    docker(
        "run", "-d", "--name", name, "--network", "host", "--memory", "512m",
        "-v", f"{work / 'datadir'}:/var/lib/mysql",
        "-v", f"{work / 'my.cnf'}:/etc/mysql/conf.d/zz.cnf:ro",
        "-v", f"{work / 'init.sql'}:/docker-entrypoint-initdb.d/01.sql:ro",
        "-e", "MARIADB_ROOT_PASSWORD=laptop-root",
        IMAGE,
    )
    deadline = time.time() + 90
    while time.time() < deadline:
        ping = docker("exec", name, "mariadb-admin", "-plaptop-root", "ping", check=False)
        if ping.returncode == 0 and "alive" in ping.stdout.lower():
            subprocess.run(["sudo", "chmod", "-R", "a+rX", str(work / "datadir")], check=True)
            return
        time.sleep(1)
    raise RuntimeError(docker("logs", name, check=False).stdout[-800:])


def sql(name: str, statement: str) -> str:
    result = docker("exec", name, "mariadb", "-plaptop-root", "-N", "-e", statement)
    return result.stdout


def materialise(pairing_path: Path) -> tuple[dict, Path, Path]:
    pairing = json.loads(pairing_path.read_text())
    work = pairing_path.parent / f".transport-{pairing['customerId']}"
    work.mkdir(parents=True, exist_ok=True)
    key = work / "id_ed25519"
    key.write_text(pairing["sshPrivateKey"])
    key.chmod(0o600)
    known = work / "known_hosts"
    known.write_text(pairing["knownHosts"] + "\n")
    return pairing, key, known


def ceremony(directory: Path) -> str:
    started = start_ceremony(directory)
    words = started["words"]
    questions = quiz(directory)
    confirm_ceremony(directory, {str(item["index"]): words[item["index"]] for item in questions})
    return " ".join(words)


def push(customer_id: str, pairing_path: Path, container: str, force_base: bool = False) -> dict:
    pairing, key, known = materialise(pairing_path)
    client = SshHubClient(pairing, key, known)
    work = LAB / customer_id
    subprocess.run(["sudo", "chmod", "-R", "a+rX", str(work / "datadir")], check=False)
    return sync_once(
        keystore_dir=work / "keys",
        client=client,
        container=container,
        root_password="laptop-root",
        database="frontend",
        datadir=work / "datadir",
        attachments=work / "attachments",
        cursor_path=work / "cursor.json",
        force_base=force_base,
    )


def main() -> None:
    say("fresh hub, transport keys only")
    subprocess.run(["sudo", "fuser", "-k", "2222/tcp"], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    subprocess.run(["sudo", "pkill", "-f", "sshd -f"], check=False)
    # Leftover replica containers from the retired hub run as uid 999, which is
    # the le-alpha account. usermod cannot change that account while they live.
    for name in (
        "logicethos-replica-alpha", "logicethos-replica-beta",
        "logicethos-laptop-alpha", "logicethos-laptop-beta",
        "logicethos-zk-alpha", "logicethos-zk-beta", "logicethos-zk-restored",
    ):
        docker("rm", "-f", name, check=False)
    subprocess.run(["sudo", "pkill", "-f", "gocryptfs"], check=False)
    subprocess.run(["sudo", "umount", "/workspace/build/hub/customers/alpha/plain"], check=False)
    subprocess.run(["sudo", "umount", "/workspace/build/hub/customers/beta/plain"], check=False)
    for name in ("alpha", "beta", "restored"):
        docker("rm", "-f", f"logicethos-zk-{name}", check=False)
    if HUB.exists():
        subprocess.run(["sudo", "rm", "-rf", str(HUB)], check=True)
    init_transport(HUB)
    alpha_pair = LAB / "alpha.pair.json"
    beta_pair = LAB / "beta.pair.json"
    add_customer(HUB, "alpha", hub_host="127.0.0.1", out=alpha_pair)
    add_customer(HUB, "beta", hub_host="127.0.0.1", out=beta_pair)
    # The pairing files contain a transport key and no data key.
    for path in (alpha_pair, beta_pair):
        text = path.read_text()
        if "phraseWrap" in text or "dek" in text.lower():
            raise SystemExit("Pairing file contains key material it must not")

    say("two laptops create their own recovery phrases")
    start_db(
        "logicethos-zk-alpha", 34061, 11001, LAB / "alpha",
        "CREATE DATABASE frontend; CREATE TABLE frontend.books (id INT PRIMARY KEY AUTO_INCREMENT, note VARCHAR(190));",
    )
    start_db(
        "logicethos-zk-beta", 34062, 11002, LAB / "beta",
        "CREATE DATABASE frontend; CREATE TABLE frontend.books (id INT PRIMARY KEY AUTO_INCREMENT, note VARCHAR(190));",
    )
    phrase_alpha = ceremony(LAB / "alpha" / "keys")
    phrase_beta = ceremony(LAB / "beta" / "keys")
    (LAB / "alpha" / "attachments" / "deed.txt").write_text(MARKER + "\n")
    (LAB / "beta" / "attachments" / "deed.txt").write_text("ZK-SECRET-BETA-ROW\n")
    sql("logicethos-zk-alpha", f"INSERT INTO frontend.books (note) VALUES ('{MARKER}');")
    sql("logicethos-zk-beta", "INSERT INTO frontend.books (note) VALUES ('beta-only');")

    say("encrypted push of a base backup, binlog, and attachments")
    push("alpha", alpha_pair, "logicethos-zk-alpha", force_base=True)
    push("beta", beta_pair, "logicethos-zk-beta", force_base=True)
    if plaintext_leaks(HUB, "alpha", MARKER) or plaintext_leaks(HUB, "beta", "beta-only"):
        raise SystemExit("Hub objects contain plaintext")
    if plaintext_leaks(HUB, "beta", MARKER):
        raise SystemExit("Alpha's secret is in beta's store")

    say("disconnect alpha, write another row, then catch up")
    before = len(list((HUB / "customers" / "alpha" / "objects").iterdir()))
    sql("logicethos-zk-alpha", "INSERT INTO frontend.books (note) VALUES ('alpha-while-offline');")
    during = len(list((HUB / "customers" / "alpha" / "objects").iterdir()))
    if during != before:
        raise SystemExit("Hub changed while alpha was offline")
    push("alpha", alpha_pair, "logicethos-zk-alpha")
    after = len(list((HUB / "customers" / "alpha" / "objects").iterdir()))
    if after <= before:
        raise SystemExit("Catch-up did not upload the new binlog")
    sql("logicethos-zk-beta", "INSERT INTO frontend.books (note) VALUES ('beta-continues');")
    push("beta", beta_pair, "logicethos-zk-beta")

    say("restore alpha onto a fresh database with the recovery phrase")
    start_db("logicethos-zk-restored", 34063, 11003, LAB / "restored", "SELECT 1;")
    keystore = json.loads((LAB / "alpha" / "keys" / "keystore.json").read_text())
    # Prove the phrase unwraps without the device key.
    dek = recover_dek_with_phrase(keystore, phrase_alpha)
    if not dek:
        raise SystemExit("Phrase did not recover a key")
    pairing, key, known = materialise(alpha_pair)
    restore_with_phrase(
        phrase=phrase_alpha,
        keystore=keystore,
        client=SshHubClient(pairing, key, known),
        container="logicethos-zk-restored",
        root_password="laptop-root",
        work=LAB / "restored" / "binlogs",
        attachments_dir=LAB / "restored" / "files",
    )
    restored = sql("logicethos-zk-restored", "SELECT note FROM frontend.books ORDER BY id;")
    if MARKER not in restored or "alpha-while-offline" not in restored:
        raise SystemExit(f"Restore missing rows:\n{restored}")
    if "beta-only" in restored:
        raise SystemExit("Restore included the other customer's data")
    deed = (LAB / "restored" / "files" / "deed.txt").read_text()
    if MARKER not in deed:
        raise SystemExit("Attachment did not restore")
    print(json.dumps({"restoredRows": [line for line in restored.splitlines() if line], "attachment": deed.strip()}, indent=2))
    print("\nPROOF_OK")


if __name__ == "__main__":
    main()
