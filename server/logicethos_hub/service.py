"""Create customers and keep each replica pointed at that laptop's tunnel."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import tempfile
import textwrap
from pathlib import Path

from . import certs, keys, models, replica, sshhub, volume

HUB_PORT = 2222
IMAGE = replica.IMAGE


def hub_from_env() -> Path:
    return Path(os.environ.get("LOGICETHOS_HUB_ROOT", "/var/lib/logicethos-hub"))


def init_hub(hub: Path) -> None:
    hub.mkdir(parents=True, exist_ok=True)
    keys.load_or_create_master(hub)
    certs.ensure_ca(hub)
    sshhub.ensure_host_key(hub)
    (hub / "customers").mkdir(exist_ok=True)
    (hub / "homes").mkdir(exist_ok=True)
    pointer = Path("/etc/logicethos-hub.root")
    if not pointer.is_file() or pointer.read_text().strip() != str(hub):
        subprocess.run(["sudo", "tee", str(pointer)], input=str(hub) + "\n", text=True, stdout=subprocess.DEVNULL, check=True)
        subprocess.run(["sudo", "chmod", "644", str(pointer)], check=True)
    state = hub / "state.json"
    if not state.is_file():
        models.write_json(state, {"nextIndex": 1, "customers": []})
    sshhub.ensure_sshd(hub, HUB_PORT)


def _state(hub: Path) -> dict:
    return models.read_json(hub / "state.json")


def _save_state(hub: Path, state: dict) -> None:
    models.write_json(hub / "state.json", state)


def customer_dir(hub: Path, customer_id: str) -> Path:
    return hub / "customers" / customer_id


def load_record(hub: Path, customer_id: str) -> dict:
    path = customer_dir(hub, customer_id) / "record.json"
    if not path.is_file():
        raise SystemExit(f"Unknown customer {customer_id}")
    return models.read_json(path)


def save_record(hub: Path, record: dict) -> None:
    models.write_json(customer_dir(hub, record["id"]) / "record.json", record)


def load_secret(hub: Path, customer_id: str) -> dict:
    blob = (customer_dir(hub, customer_id) / "secret.sealed").read_bytes()
    return json.loads(keys.open_sealed(keys.load_or_create_master(hub), blob))


def save_secret(hub: Path, customer_id: str, secret: dict) -> None:
    blob = keys.seal(keys.load_or_create_master(hub), json.dumps(secret).encode())
    path = customer_dir(hub, customer_id) / "secret.sealed"
    path.write_bytes(blob)
    os.chmod(path, 0o600)


def add_customer(hub: Path, customer_id: str, *, hub_host: str, out: Path) -> dict:
    init_hub(hub)
    customer_id = models.check_customer_id(customer_id)
    folder = customer_dir(hub, customer_id)
    if (folder / "record.json").is_file():
        raise SystemExit(f"{customer_id} already exists")
    state = _state(hub)
    index = int(state["nextIndex"])
    tunnel_port = 25000 + index
    replica_port = 26000 + index
    laptop_server_id = 10000 + index
    replica_server_id = 20000 + index
    state["nextIndex"] = index + 1
    state["customers"] = list(dict.fromkeys([*state.get("customers", []), customer_id]))
    _save_state(hub, state)

    folder.mkdir(parents=True)
    (folder / "cipher").mkdir()
    (folder / "plain").mkdir()
    username = f"le-{customer_id}"
    private_key, public_key = sshhub.generate_keypair(folder, "tunnel")
    # The private key is handed to the laptop and removed from the hub below.
    ca_key, ca_pem = certs.ensure_ca(hub)
    work = folder / "issued"
    work.mkdir()
    certs.issue_cert(ca_key, ca_pem, f"laptop-{customer_id}", work / "server.key", work / "server.pem", server=True)
    certs.issue_cert(ca_key, ca_pem, f"replica-{customer_id}", work / "client.key", work / "client.pem", server=False)
    secret = {
        "volumePassphrase": os.urandom(24).hex(),
        "replicatorPassword": os.urandom(18).hex(),
        "replicaRootPassword": os.urandom(18).hex(),
        "clientKey": (work / "client.key").read_text(),
        "clientPem": (work / "client.pem").read_text(),
    }
    save_secret(hub, customer_id, secret)
    pass_file = folder / "volume.pass"
    pass_file.write_text(secret["volumePassphrase"])
    os.chmod(pass_file, 0o600)
    volume.init_volume(folder / "cipher", pass_file)
    volume.mount_volume(folder / "cipher", folder / "plain", pass_file)
    for name in ("mariadb", "attachments", "certs"):
        (folder / "plain" / name).mkdir(exist_ok=True)
    _install_client_certs(folder, secret, ca_pem.read_text())
    pass_file.unlink()

    home = hub / "homes" / username
    sshhub.ensure_system_user(username, home)
    sshhub.write_authorized_keys(hub, username, public_key, tunnel_port)
    sshhub.ensure_sshd(hub, HUB_PORT)

    record = {
        "id": customer_id,
        "user": username,
        "database": "frontend",
        "tunnelPort": tunnel_port,
        "replicaPort": replica_port,
        "laptopServerId": laptop_server_id,
        "replicaServerId": replica_server_id,
        "tunnelPublicKey": public_key,
        "suspended": False,
        "bootstrapped": False,
        "lastSeen": None,
        "createdAt": models.iso(models.utcnow()),
    }
    save_record(hub, record)
    pairing = {
        "version": 1,
        "customerId": customer_id,
        "hubHost": hub_host,
        "hubPort": HUB_PORT,
        "hubUser": username,
        "sshPrivateKey": private_key,
        "knownHosts": sshhub.known_hosts_line(hub, hub_host, HUB_PORT),
        "tunnelListenPort": tunnel_port,
        "database": "frontend",
        "replicatorUser": "replicator",
        "replicatorPassword": secret["replicatorPassword"],
        "serverId": laptop_server_id,
        "caPem": ca_pem.read_text(),
        "serverCert": (work / "server.pem").read_text(),
        "serverKey": (work / "server.key").read_text(),
        "binlogRetentionDays": models.BINLOG_RETENTION_DAYS,
        "warnOfflineDays": models.WARN_OFFLINE_DAYS,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    models.write_json(out, pairing, 0o600)
    # The laptop private key and server key do not stay on the hub.
    (folder / "tunnel").unlink(missing_ok=True)
    (folder / "tunnel.pub").unlink(missing_ok=True)
    for issued in work.iterdir():
        if issued.name != "client.pem":
            if issued.is_file() and "key" in issued.name:
                keys.shred_file(issued)
            elif issued.is_file():
                issued.unlink()
    (work / "client.pem").unlink(missing_ok=True)
    write_status(hub, record, {"connection": "offline", "lagSeconds": None, "lastError": None})
    return record


def _sudo_write(path: Path, text: str) -> None:
    subprocess.run(["sudo", "mkdir", "-p", str(path.parent)], check=True)
    subprocess.run(["sudo", "tee", str(path)], input=text, text=True, stdout=subprocess.DEVNULL, check=True)


def _install_client_certs(folder: Path, secret: dict, ca_pem: str) -> None:
    certs_dir = folder / "plain" / "certs"
    _sudo_write(certs_dir / "ca.pem", ca_pem)
    _sudo_write(certs_dir / "client.pem", secret["clientPem"])
    _sudo_write(certs_dir / "client.key", secret["clientKey"])
    subprocess.run(["sudo", "chown", "-R", "999:999", str(certs_dir)], check=True)
    subprocess.run(["sudo", "chmod", "755", str(certs_dir)], check=True)
    subprocess.run(
        ["sudo", "chmod", "644", str(certs_dir / "client.key"), str(certs_dir / "client.pem"), str(certs_dir / "ca.pem")],
        check=True,
    )


def suspend_customer(hub: Path, customer_id: str) -> None:
    record = load_record(hub, customer_id)
    record["suspended"] = True
    save_record(hub, record)
    sshhub.clear_authorized_keys(hub, record["user"])
    sshhub.ensure_sshd(hub, HUB_PORT)
    subprocess.run(["sudo", "pkill", "-f", f"sshd: {record['user']}"], check=False)
    replica.stop_container(replica.container_name(customer_id))
    plain = customer_dir(hub, customer_id) / "plain"
    if volume.is_mounted(plain):
        volume.unmount_volume(plain)
    write_status(hub, record, {"connection": "suspended", "lagSeconds": None, "lastError": "Suspended"})


def resume_customer(hub: Path, customer_id: str) -> None:
    record = load_record(hub, customer_id)
    record["suspended"] = False
    save_record(hub, record)
    # The public key was not stored after add. Resume requires the pairing file's
    # public half, which we keep in record["tunnelPublicKey"].
    if not record.get("tunnelPublicKey"):
        raise SystemExit("This customer has no stored public key to restore")
    sshhub.write_authorized_keys(hub, record["user"], record["tunnelPublicKey"], record["tunnelPort"])
    sshhub.ensure_sshd(hub, HUB_PORT)


def remove_customer(hub: Path, customer_id: str, *, shred: bool) -> None:
    record = load_record(hub, customer_id)
    suspend_customer(hub, customer_id)
    if shred:
        secret_path = customer_dir(hub, customer_id) / "secret.sealed"
        keys.shred_file(secret_path)
        volume_pass = customer_dir(hub, customer_id) / "volume.pass"
        keys.shred_file(volume_pass)
    state = _state(hub)
    state["customers"] = [item for item in state.get("customers", []) if item != customer_id]
    _save_state(hub, state)
    record["removed"] = True
    save_record(hub, record)


def list_customers(hub: Path) -> list[dict]:
    rows = []
    for customer_id in _state(hub).get("customers", []):
        record = load_record(hub, customer_id)
        status = models.read_json(customer_dir(hub, customer_id) / "status.json")
        rows.append({**record, **{k: status.get(k) for k in ("connection", "lagSeconds", "lastError", "warning", "lastSeen")}})
    return rows


def write_status(hub: Path, record: dict, fields: dict) -> None:
    path = customer_dir(hub, record["id"]) / "status.json"
    current = models.read_json(path)
    current.update(fields)
    current["customerId"] = record["id"]
    current["updatedAt"] = models.iso(models.utcnow())
    if "lastSeen" not in current:
        current["lastSeen"] = record.get("lastSeen")
    warning = models.offline_warning(
        models.parse_time(current.get("lastSeen")),
        connected=current.get("connection") == "connected",
    )
    current["warning"] = warning
    models.write_json(path, current)


def port_open(port: int) -> bool:
    probe = socket.socket()
    probe.settimeout(0.4)
    try:
        probe.connect(("127.0.0.1", port))
        return True
    except OSError:
        return False
    finally:
        probe.close()


def _passfile(secret: dict) -> Path:
    handle = tempfile.NamedTemporaryFile("w", delete=False)
    handle.write(secret["volumePassphrase"])
    handle.close()
    os.chmod(handle.name, 0o600)
    return Path(handle.name)


def ensure_mounted(hub: Path, record: dict) -> Path:
    folder = customer_dir(hub, record["id"])
    secret = load_secret(hub, record["id"])
    pass_file = _passfile(secret)
    try:
        volume.mount_volume(folder / "cipher", folder / "plain", pass_file)
    finally:
        keys.shred_file(pass_file)
    _install_client_certs(folder, secret, (hub / "ca.pem").read_text())
    subprocess.run(
        ["sudo", "mkdir", "-p", str(folder / "plain" / "attachments"), str(folder / "plain" / "mariadb")],
        check=True,
    )
    subprocess.run(
        ["sudo", "chown", f"{record['user']}:{record['user']}", str(folder / "plain" / "attachments")],
        check=True,
    )
    return folder / "plain"


def ensure_replica(hub: Path, record: dict) -> None:
    if record.get("suspended"):
        return
    plain = ensure_mounted(hub, record)
    secret = load_secret(hub, record["id"])
    cnf = customer_dir(hub, record["id"]) / "replica.cnf"
    replica.write_replica_cnf(
        cnf,
        port=record["replicaPort"],
        server_id=record["replicaServerId"],
        database=record["database"],
    )
    datadir = plain / "mariadb"
    subprocess.run(["sudo", "chown", "-R", "999:999", str(datadir)], check=True)
    name = replica.container_name(record["id"])
    replica.ensure_container(
        name,
        [
            "--network",
            "host",
            "--memory",
            "512m",
            "--cpus",
            "0.4",
            "-v",
            f"{datadir}:/var/lib/mysql",
            "-v",
            f"{plain / 'certs'}:/certs:ro",
            "-v",
            f"{cnf}:/etc/mysql/conf.d/zz-logicethos.cnf:ro",
            "-e",
            f"MARIADB_ROOT_PASSWORD={secret['replicaRootPassword']}",
            IMAGE,
        ],
    )
    replica.wait_for_sql(name, secret["replicaRootPassword"])


def bootstrap_replication(hub: Path, record: dict) -> None:
    """Copy the current database through the tunnel, then follow GTID."""
    secret = load_secret(hub, record["id"])
    name = replica.container_name(record["id"])
    certs_dir = customer_dir(hub, record["id"]) / "plain" / "certs"
    dump = replica.docker(
        "run",
        "--rm",
        "--network",
        "host",
        "-v",
        f"{certs_dir}:/certs:ro",
        IMAGE,
        "mariadb-dump",
        "-h",
        "127.0.0.1",
        "-P",
        str(record["tunnelPort"]),
        "-u",
        "replicator",
        f"-p{secret['replicatorPassword']}",
        "--ssl",
        "--ssl-ca=/certs/ca.pem",
        "--ssl-verify-server-cert",
        "--single-transaction",
        "--databases",
        record["database"],
    )
    gtid = replica.docker(
        "run",
        "--rm",
        "--network",
        "host",
        "-v",
        f"{certs_dir}:/certs:ro",
        IMAGE,
        "mariadb",
        "-h",
        "127.0.0.1",
        "-P",
        str(record["tunnelPort"]),
        "-u",
        "replicator",
        f"-p{secret['replicatorPassword']}",
        "--ssl",
        "--ssl-ca=/certs/ca.pem",
        "--ssl-verify-server-cert",
        "-N",
        "-e",
        "SELECT @@gtid_current_pos",
    ).stdout
    gtid_text = gtid
    gtid = ""
    for line in gtid_text.splitlines():
        candidate = line.strip()
        if candidate and all(part.count("-") == 2 or True for part in candidate.split(",")) and candidate[0].isdigit():
            gtid = candidate
    if not gtid:
        raise RuntimeError(f"Could not read GTID from the laptop: {gtid!r}")
    replica.docker(
        "exec",
        "-i",
        name,
        "mariadb",
        f"-p{secret['replicaRootPassword']}",
        "--protocol=socket",
        input_text=dump.stdout,
    )
    change = textwrap.dedent(
        f"""
        SET GLOBAL gtid_slave_pos='{gtid}';
        """
    ) + textwrap.dedent(
        f"""
        CHANGE MASTER TO
          MASTER_HOST='127.0.0.1',
          MASTER_PORT={record['tunnelPort']},
          MASTER_USER='replicator',
          MASTER_PASSWORD='{secret['replicatorPassword']}',
          MASTER_USE_GTID=slave_pos,
          MASTER_SSL=1,
          MASTER_SSL_CA='/certs/ca.pem',
          MASTER_SSL_CERT='/certs/client.pem',
          MASTER_SSL_KEY='/certs/client.key',
          MASTER_SSL_VERIFY_SERVER_CERT=1;
        START SLAVE;
        SET GLOBAL read_only=1;
        """
    )
    replica.sql(name, secret["replicaRootPassword"], change)
    record["bootstrapped"] = True
    save_record(hub, record)


def reconcile_customer(hub: Path, customer_id: str) -> dict:
    record = load_record(hub, customer_id)
    if record.get("suspended") or record.get("removed"):
        return models.read_json(customer_dir(hub, customer_id) / "status.json")
    connected = port_open(record["tunnelPort"])
    if not connected:
        record_seen = record.get("lastSeen")
        write_status(
            hub,
            record,
            {
                "connection": "offline",
                "lagSeconds": None,
                "lastError": "Laptop tunnel is not connected",
                "lastSeen": record_seen,
            },
        )
        return models.read_json(customer_dir(hub, customer_id) / "status.json")
    record["lastSeen"] = models.iso(models.utcnow())
    save_record(hub, record)
    try:
        ensure_replica(hub, record)
        if not record.get("bootstrapped"):
            bootstrap_replication(hub, record)
            record = load_record(hub, customer_id)
        secret = load_secret(hub, customer_id)
        replica.sql(replica.container_name(customer_id), secret["replicaRootPassword"], "SET GLOBAL read_only=1;")
        status = replica.slave_status(replica.container_name(customer_id), secret["replicaRootPassword"])
        io_running = status.get("Slave_IO_Running") or status.get("Replica_IO_Running")
        sql_running = status.get("Slave_SQL_Running") or status.get("Replica_SQL_Running")
        lag_raw = status.get("Seconds_Behind_Master")
        if lag_raw is None:
            lag_raw = status.get("Seconds_Behind_Source")
        lag = int(lag_raw) if lag_raw and lag_raw.isdigit() else None
        last_error = status.get("Last_IO_Error") or status.get("Last_SQL_Error") or ""
        healthy = io_running == "Yes" and sql_running == "Yes"
        write_status(
            hub,
            record,
            {
                "connection": "connected" if healthy else "replicating",
                "lagSeconds": lag,
                "ioRunning": io_running,
                "sqlRunning": sql_running,
                "gtid": status.get("Executed_Gtid_Set") or status.get("Gtid_Slave_Pos"),
                "lastError": last_error or None,
                "lastSeen": record["lastSeen"],
                "masterPort": status.get("Master_Port") or status.get("Source_Port"),
            },
        )
    except Exception as exc:
        write_status(
            hub,
            record,
            {
                "connection": "error",
                "lagSeconds": None,
                "lastError": str(exc)[:500],
                "lastSeen": record.get("lastSeen"),
            },
        )
    return models.read_json(customer_dir(hub, customer_id) / "status.json")


def reconcile_all(hub: Path) -> list[dict]:
    rows = []
    for customer_id in _state(hub).get("customers", []):
        rows.append(reconcile_customer(hub, customer_id))
    return rows
