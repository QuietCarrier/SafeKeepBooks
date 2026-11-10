"""Sign a new computer into a customer account.

The password authenticates the upload channel. It is not the data key and it
does not decrypt anything. A successful sign-in enrols a new SSH key for this
computer and forgets the password.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

from logicethos_hub.models import check_customer_id
from logicethos_hub.sshhub import generate_keypair
from logicethos_zk.access import HUB_PORT


def ssh_password(
    *,
    password: str,
    host: str,
    port: int,
    user: str,
    known: Path,
    command: list[str],
    stdin: bytes | None = None,
) -> subprocess.CompletedProcess:
    work = known.parent
    work.mkdir(parents=True, exist_ok=True)
    askpass = work / "askpass.sh"
    askpass.write_text("#!/bin/sh\nprintf '%s\\n' \"$LOGICETHOS_ASKPASS\"\n")
    askpass.chmod(0o700)
    if not known.exists():
        known.write_text("")
    env = os.environ.copy()
    env["LOGICETHOS_ASKPASS"] = password
    env["SSH_ASKPASS"] = str(askpass)
    env["SSH_ASKPASS_REQUIRE"] = "force"
    env["DISPLAY"] = env.get("DISPLAY") or ":0"
    checking = "accept-new" if known.stat().st_size == 0 else "yes"
    result = subprocess.run(
        [
            "ssh",
            "-p", str(port),
            "-o", f"UserKnownHostsFile={known}",
            "-o", "GlobalKnownHostsFile=/dev/null",
            "-o", f"StrictHostKeyChecking={checking}",
            "-o", "PreferredAuthentications=password",
            "-o", "PubkeyAuthentication=no",
            "-o", "ConnectTimeout=15",
            "-o", "NumberOfPasswordPrompts=1",
            "-o", "RequestTTY=no",
            "-T",
            f"{user}@{host}",
            *command,
        ],
        input=stdin,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        check=False,
    )
    askpass.unlink(missing_ok=True)
    return result


def sign_in(
    *,
    hub_host: str,
    hub_port: int,
    customer_id: str,
    password: str,
    device_label: str,
    work: Path,
) -> dict:
    customer_id = check_customer_id(customer_id.strip())
    if not password.strip():
        raise RuntimeError("Enter the account password. It is not the 24-word recovery phrase.")
    work.mkdir(parents=True, exist_ok=True)
    private_path = work / "id_ed25519"
    if private_path.exists():
        private_path.unlink()
        Path(str(private_path) + ".pub").unlink(missing_ok=True)
    private_key, public_key = generate_keypair(work, "id_ed25519")
    known = work / "known_hosts"
    user = f"le-{customer_id}"
    result = ssh_password(
        password=password,
        host=hub_host,
        port=hub_port,
        user=user,
        known=known,
        command=["enroll", device_label or "This computer"],
        stdin=(public_key.strip() + "\n").encode(),
    )
    if result.returncode != 0:
        detail = result.stderr.decode()[-400:]
        if "Permission denied" in detail:
            raise RuntimeError(
                "That account password was not accepted. It is the sign-in from when the company was registered, not the recovery phrase."
            )
        raise RuntimeError(detail or "Could not sign in to the hub")
    enrolled = json.loads(result.stdout.decode())
    pairing = {
        "version": 2,
        "purpose": "transport-only",
        "customerId": customer_id,
        "hubHost": hub_host,
        "hubPort": hub_port or HUB_PORT,
        "hubUser": user,
        "sshPrivateKey": private_key,
        "knownHosts": known.read_text().strip(),
        "deviceId": enrolled["id"],
        "deviceLabel": enrolled["label"],
        "note": "This key only lets this computer upload ciphertext. It cannot decrypt the books.",
    }
    return pairing
