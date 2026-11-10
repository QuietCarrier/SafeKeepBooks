"""One MariaDB container per customer, memory-capped and read-mostly."""

from __future__ import annotations

import subprocess
import textwrap
import time
from pathlib import Path

IMAGE = "mariadb:11.8"


def docker(*args: str, input_text: str | None = None, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(
        ["sudo", "docker", *args],
        check=False,
        text=True,
        input=input_text,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    if check and result.returncode != 0:
        raise RuntimeError(result.stdout.strip() or f"docker {' '.join(args[:3])} failed")
    return result


def container_name(customer_id: str) -> str:
    return f"logicethos-replica-{customer_id}"


def write_replica_cnf(path: Path, *, port: int, server_id: int, database: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        textwrap.dedent(
            f"""\
            [mysqld]
            bind-address = 127.0.0.1
            port = {port}
            server-id = {server_id}
            gtid-domain-id = 0
            log-bin
            log-basename = replica
            binlog-format = ROW
            binlog-expire-logs-seconds = 86400
            replicate-do-db = {database}
            innodb-buffer-pool-size = 128M
            max-connections = 30
            innodb-flush-log-at-trx-commit = 1
            sync-binlog = 1
            skip-name-resolve
            character-set-server = utf8mb4
            collation-server = utf8mb4_unicode_ci
            """
        )
    )


def write_laptop_cnf(path: Path, *, port: int, server_id: int) -> None:
    path.write_text(
        textwrap.dedent(
            f"""\
            [mysqld]
            bind-address = 127.0.0.1
            port = {port}
            server-id = {server_id}
            gtid-domain-id = 0
            gtid-strict-mode = ON
            log-bin
            log-basename = laptop
            binlog-format = ROW
            log-slave-updates = ON
            binlog-expire-logs-seconds = 1209600
            innodb-flush-log-at-trx-commit = 1
            sync-binlog = 1
            innodb-buffer-pool-size = 128M
            max-connections = 30
            skip-name-resolve
            character-set-server = utf8mb4
            collation-server = utf8mb4_unicode_ci
            ssl-ca = /certs/ca.pem
            ssl-cert = /certs/server.pem
            ssl-key = /certs/server.key
            """
        )
    )


def ensure_container(name: str, run_args: list[str]) -> None:
    inspect = docker("inspect", "-f", "{{.State.Running}}", name, check=False)
    if inspect.returncode == 0 and inspect.stdout.strip() == "true":
        return
    if inspect.returncode == 0:
        docker("start", name)
        return
    docker("run", "-d", "--name", name, *run_args)


def wait_for_sql(name: str, root_password: str, timeout: int = 90) -> None:
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        result = docker(
            "exec",
            name,
            "mariadb-admin",
            f"-p{root_password}",
            "--protocol=socket",
            "ping",
            check=False,
        )
        last = result.stdout
        if result.returncode == 0 and "alive" in result.stdout.lower():
            return
        time.sleep(1)
    raise RuntimeError(f"{name} did not become ready: {last.strip()}")


def sql(name: str, root_password: str, statement: str) -> str:
    result = docker(
        "exec",
        name,
        "mariadb",
        f"-p{root_password}",
        "--protocol=socket",
        "-e",
        statement,
    )
    return result.stdout


def slave_status(name: str, root_password: str) -> dict[str, str]:
    text = sql(name, root_password, "SHOW SLAVE STATUS\\G")
    found: dict[str, str] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        found[key.strip()] = value.strip()
    return found


def stop_container(name: str) -> None:
    docker("rm", "-f", name, check=False)
