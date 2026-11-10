"""Restore a company onto a computer that has never seen it.

Sign-in uses the account password. Unlocking uses the recovery phrase or a
YubiKey. Those are different secrets. The hub never receives the phrase.
"""

from __future__ import annotations

import json
from pathlib import Path

from logicethos_zk.client import SshHubClient
from logicethos_zk.keystore import install_restored_keystore, recover_dek_with_phrase
from logicethos_zk.restore import apply_downloaded, download_restore
from logicethos_zk.signin import sign_in

STEPS = (
    ("sign-in", "Sign in to your account"),
    ("enroll", "Register this computer"),
    ("unlock", "Unlock your books"),
    ("base", "Download the company backup"),
    ("binlog", "Download database history"),
    ("files", "Download attachments"),
    ("rebuild", "Rebuild the company on this computer"),
    ("revoke", "Sign out the old computer"),
    ("sync", "Keep this computer in sync"),
)


class Progress:
    def __init__(self) -> None:
        self.steps = [{"id": step_id, "label": label, "state": "waiting", "detail": ""} for step_id, label in STEPS]
        self.done = False
        self.error = None
        self.result: dict = {}

    def set(self, step_id: str, state: str, detail: str = "") -> None:
        for step in self.steps:
            if step["id"] == step_id:
                step["state"] = state
                step["detail"] = detail
        self.emit()

    def emit(self) -> None:
        print(json.dumps({
            "steps": self.steps,
            "done": self.done,
            "error": self.error,
            "result": self.result,
        }), flush=True)

    def fail(self, step_id: str, message: str) -> None:
        self.error = message
        self.set(step_id, "error", message)
        raise RuntimeError(message)


def _materialise(pairing: dict, work: Path) -> tuple[Path, Path]:
    key = work / "id_ed25519"
    if not key.is_file():
        key.write_text(pairing["sshPrivateKey"])
        key.chmod(0o600)
    known = work / "known_hosts"
    if not known.is_file():
        known.write_text(pairing["knownHosts"] + "\n")
    return key, known


def restore_account(
    *,
    hub_host: str,
    hub_port: int,
    customer_id: str,
    account_password: str,
    device_label: str,
    phrase: str,
    data_dir: Path,
    revoke_device_ids: list[str] | None = None,
    revoke_others: bool = False,
    container: str | None = None,
    root_password: str | None = None,
) -> dict:
    progress = Progress()
    work = data_dir / "transport"
    inbox = data_dir / "restore-inbox"
    try:
        progress.set("sign-in", "active", hub_host)
        pairing = sign_in(
            hub_host=hub_host,
            hub_port=int(hub_port),
            customer_id=customer_id,
            password=account_password,
            device_label=device_label or "This computer",
            work=work,
        )
        progress.set("sign-in", "done", pairing["customerId"])
        progress.set("enroll", "done", pairing["deviceLabel"])
        key, known = _materialise(pairing, work)
        client = SshHubClient(pairing, key, known)
        others = [item for item in client.devices() if item["id"] != pairing["deviceId"]]
        progress.result = {"deviceId": pairing["deviceId"], "otherDevices": others}

        progress.set("unlock", "active", "Checking the recovery phrase on this computer")
        wraps = client.list("wrap")
        if not wraps:
            progress.fail("unlock", "This account has no recovery wrap on the hub yet.")
        newest = sorted(wraps, key=lambda item: item["uploadedAt"])[-1]
        wrapped = json.loads(client.get(newest["sha256"]).decode())
        try:
            dek = recover_dek_with_phrase(wrapped, phrase.strip())
        except Exception as exc:
            progress.fail("unlock", "That recovery phrase does not open this backup. Check the 24 words.")
            raise exc
        install_restored_keystore(
            data_dir / "keys",
            dek,
            wrapped["phraseWrap"],
            wrapped.get("yubikeys") or [],
        )
        progress.set("unlock", "done", "Unlocked on this computer")

        def on_step(step_id: str, state: str, detail: str) -> None:
            progress.set(step_id, state, detail)

        downloaded = download_restore(client, dek, inbox, inbox / "files", on_step)
        progress.set("rebuild", "active", "Writing the company onto this computer")
        if container:
            apply_downloaded(container, root_password or "", downloaded)
            progress.set("rebuild", "done", "Database, history, and attachments restored")
        else:
            progress.set("rebuild", "done", "Database, history, and attachments saved on this computer")

        revoked = []
        chosen = [item for item in (revoke_device_ids or []) if item and item != pairing["deviceId"]]
        if revoke_others:
            chosen = [item["id"] for item in others]
        if chosen:
            progress.set("revoke", "active", f"{len(chosen)} computer{'s' if len(chosen) != 1 else ''}")
            for device_id in chosen:
                client.revoke(device_id)
                revoked.append(device_id)
            progress.set("revoke", "done", "The old computer can no longer reach the hub")
        else:
            progress.set("revoke", "done", "No other computer was signed out")

        pairing_path = data_dir / "cloud-pairing.json"
        pairing_path.write_text(json.dumps(pairing, indent=2) + "\n")
        pairing_path.chmod(0o600)
        status = {
            "paired": True,
            "connection": "connected",
            "lastSyncAt": downloaded["header"].get("createdAt"),
            "lagSeconds": 0,
            "lastError": None,
            "warning": None,
            "message": "This computer is signed in. Uploads are encrypted here. The hub cannot read them.",
        }
        (data_dir / "cloud-status.json").write_text(json.dumps(status, indent=2) + "\n")
        (data_dir / "restore-complete.json").write_text(json.dumps({
            "customerId": pairing["customerId"],
            "deviceId": pairing["deviceId"],
            "attachments": downloaded["attachments"],
            "binlogFiles": sorted(downloaded["binlogs"]),
        }, indent=2) + "\n")
        progress.set("sync", "done", "This computer will keep uploading ciphertext")
        progress.done = True
        progress.result = {
            "deviceId": pairing["deviceId"],
            "customerId": pairing["customerId"],
            "revoked": revoked,
            "attachments": downloaded["attachments"],
            "otherDevices": others,
        }
        progress.emit()
        return progress.result
    except RuntimeError:
        raise
    except Exception as exc:
        if progress.error is None:
            progress.fail("rebuild", str(exc)[:400])
        raise
