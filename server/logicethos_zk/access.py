"""Transport accounts. These keys authenticate a customer. They do not decrypt data."""

from __future__ import annotations

import json
import os
from pathlib import Path

from logicethos_hub import sshhub
from logicethos_zk.crypto import WORDLIST
from logicethos_zk.devices import authorized_keys_text, new_device, save_devices
from logicethos_zk.store import DEFAULT_QUOTA, ensure_customer

HUB_PORT = 2222


def init_transport(hub: Path) -> None:
    hub.mkdir(parents=True, exist_ok=True)
    sshhub.ensure_host_key(hub)
    (hub / "customers").mkdir(exist_ok=True)
    homes = hub / "homes"
    homes.mkdir(exist_ok=True)
    import subprocess
    subprocess.run(["sudo", "chown", "root:root", str(homes)], check=True)
    subprocess.run(["sudo", "chmod", "755", str(homes)], check=True)
    pointer = Path("/etc/logicethos-hub.root")
    current = pointer.read_text().strip() if pointer.is_file() else ""
    if current != str(hub):
        import subprocess
        subprocess.run(["sudo", "tee", str(pointer)], input=str(hub) + "\n", text=True, stdout=subprocess.DEVNULL, check=True)
    shells = Path("/etc/shells")
    listed = shells.read_text() if shells.is_file() else ""
    if str(sshhub.SHELL_PATH) not in listed.splitlines():
        subprocess.run(
            ["sudo", "tee", "-a", str(shells)],
            input=str(sshhub.SHELL_PATH) + "\n",
            text=True,
            stdout=subprocess.DEVNULL,
            check=True,
        )
    sshhub.ensure_sshd(hub, HUB_PORT)


def add_customer(hub: Path, customer_id: str, *, hub_host: str, out: Path, quota: int = DEFAULT_QUOTA) -> dict:
    from logicethos_hub.models import check_customer_id
    customer_id = check_customer_id(customer_id)
    init_transport(hub)
    username = f"le-{customer_id}"
    folder = hub / "customers" / customer_id
    folder.mkdir(parents=True, exist_ok=True)
    private_key, public_key = sshhub.generate_keypair(folder, "transport")
    home = hub / "homes" / username
    sshhub.ensure_system_user(username, home)
    device = new_device(public_key, "Original computer")
    save_devices(folder / "devices.json", [device])
    # Command-only keys. They cannot forward a port and they cannot decrypt anything.
    _write_device_keys(hub, username, [device])
    account_password = _set_account_password(hub, customer_id, username)
    sshhub.ensure_sshd(hub, HUB_PORT)
    ensure_customer(hub, customer_id, quota)
    pairing = {
        "version": 2,
        "purpose": "transport-only",
        "customerId": customer_id,
        "hubHost": hub_host,
        "hubPort": HUB_PORT,
        "hubUser": username,
        "sshPrivateKey": private_key,
        "knownHosts": sshhub.known_hosts_line(hub, hub_host, HUB_PORT),
        "note": "This key only lets the laptop upload ciphertext. It cannot decrypt your books.",
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(pairing, indent=2) + "\n")
    out.chmod(0o600)
    (folder / "transport").unlink(missing_ok=True)
    (folder / "transport.pub").unlink(missing_ok=True)
    (folder / "transport-public.txt").write_text(public_key + "\n")
    # The customer account writes objects. The operator can still read them,
    # and reading them does not decrypt them. The private transport key is already gone.
    import subprocess
    subprocess.run(["sudo", "chown", "-R", f"{username}:{username}", str(folder)], check=True)
    subprocess.run(["sudo", "chmod", "755", str(folder)], check=True)
    subprocess.run(["sudo", "find", str(folder), "-type", "d", "-exec", "chmod", "755", "{}", "+"], check=True)
    subprocess.run(["sudo", "find", str(folder), "-type", "f", "-exec", "chmod", "644", "{}", "+"], check=True)
    # Returned once, for the person setting up the company. It is not written
    # into the pairing file and it is not a copy of the data key.
    return {"id": customer_id, "user": username, "deviceId": device["id"], "accountPassword": account_password}


def _write_device_keys(hub: Path, username: str, devices: list[dict]) -> None:
    """Allow put/get/list only. No port forwarding, so these keys are not a database tunnel."""
    import subprocess
    path = hub / "homes" / username / "authorized_keys"
    subprocess.run(
        ["sudo", "tee", str(path)],
        input=authorized_keys_text(devices),
        text=True,
        stdout=subprocess.DEVNULL,
        check=True,
    )
    subprocess.run(["sudo", "chown", f"{username}:{username}", str(path.parent), str(path)], check=True)
    subprocess.run(["sudo", "chmod", "700", str(path.parent)], check=True)
    subprocess.run(["sudo", "chmod", "600", str(path)], check=True)


def _set_account_password(hub: Path, customer_id: str, username: str) -> str:
    """A sign-in password for a new computer. The hub stores a hash, never the password."""
    import subprocess
    words = [WORDLIST[int.from_bytes(os.urandom(2), "big") % len(WORDLIST)] for _ in range(4)]
    password = " ".join(words)
    hashed_proc = subprocess.run(
        ["openssl", "passwd", "-6", "-stdin"],
        input=password,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )
    hashed = hashed_proc.stdout.strip()
    subprocess.run(["sudo", "chpasswd", "-e"], input=f"{username}:{hashed}\n", text=True, check=True)
    verifier = hub / "customers" / customer_id / "transport-verifier.json"
    verifier.write_text(json.dumps({"kdf": "sha512crypt", "hash": hashed}, indent=2) + "\n")
    verifier.chmod(0o644)
    return password
