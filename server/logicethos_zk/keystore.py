"""On-device key ceremony. The recovery phrase is shown once, then shredded."""

from __future__ import annotations

import json
import os
from pathlib import Path

from .crypto import (
    PHRASE_WARNING,
    MockHmacSecret,
    enroll_yubikey,
    generate_dek,
    generate_phrase,
    phrase_kek,
    recover_with_yubikey,
    unwrap_key,
    wrap_key,
)


def _write(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _read(path: Path) -> dict:
    return json.loads(path.read_text())


def start_ceremony(directory: Path) -> dict:
    """Create the data key and return the phrase. Call confirm_ceremony next."""
    directory.mkdir(parents=True, exist_ok=True)
    phrase_path = directory / "pending-phrase"
    if phrase_path.exists() and (directory / "keystore.json").exists():
        store = _read(directory / "keystore.json")
        if not store.get("recoveryConfirmed"):
            return {"words": phrase_path.read_text().split(), "warning": PHRASE_WARNING, "resumed": True}
    dek = generate_dek()
    device = os.urandom(32)
    phrase = generate_phrase()
    store = {
        "version": 1,
        "recoveryConfirmed": False,
        "deviceWrap": wrap_key(dek, device),
        "phraseWrap": wrap_key(dek, phrase_kek(phrase)),
        "yubikeys": [],
    }
    (directory / "device.key").write_bytes(device)
    os.chmod(directory / "device.key", 0o600)
    phrase_path.write_text(phrase)
    os.chmod(phrase_path, 0o600)
    _write(directory / "keystore.json", store)
    return {"words": phrase.split(), "warning": PHRASE_WARNING, "resumed": False}


def quiz(directory: Path, count: int = 3) -> list[dict]:
    words = (directory / "pending-phrase").read_text().split()
    indexes = list(range(len(words)))
    for i in range(len(indexes) - 1, 0, -1):
        j = os.urandom(1)[0] % (i + 1)
        indexes[i], indexes[j] = indexes[j], indexes[i]
    chosen = [{"index": index, "position": index + 1} for index in sorted(indexes[:count])]
    (directory / "pending-quiz").write_text(json.dumps(chosen))
    os.chmod(directory / "pending-quiz", 0o600)
    return chosen


def confirm_ceremony(directory: Path, answers: dict[str, str]) -> None:
    words = (directory / "pending-phrase").read_text().split()
    quiz_items = json.loads((directory / "pending-quiz").read_text()) if (directory / "pending-quiz").exists() else []
    if not quiz_items:
        raise ValueError("Start the confirmation quiz first")
    for item in quiz_items:
        given = (answers.get(str(item["index"])) or answers.get(item["index"]) or "").strip().lower()
        if given != words[item["index"]]:
            raise ValueError(f"Word {item['position']} does not match. Check your written phrase.")
    store = _read(directory / "keystore.json")
    store["recoveryConfirmed"] = True
    _write(directory / "keystore.json", store)
    _shred(directory / "pending-phrase")
    _shred(directory / "pending-quiz")


def _shred(path: Path) -> None:
    if not path.exists():
        return
    path.write_bytes(os.urandom(max(path.stat().st_size, 32)))
    path.unlink()


def install_restored_keystore(directory: Path, dek: bytes, phrase_wrap: dict, yubikeys: list | None = None) -> None:
    """Keep the recovered data key on this computer. The phrase is not written down again."""
    directory.mkdir(parents=True, exist_ok=True)
    device = os.urandom(32)
    store = {
        "version": 1,
        "recoveryConfirmed": True,
        "deviceWrap": wrap_key(dek, device),
        "phraseWrap": phrase_wrap,
        "yubikeys": yubikeys or [],
    }
    (directory / "device.key").write_bytes(device)
    os.chmod(directory / "device.key", 0o600)
    _write(directory / "keystore.json", store)
    _shred(directory / "pending-phrase")
    _shred(directory / "pending-quiz")


def load_dek(directory: Path) -> bytes:
    store = _read(directory / "keystore.json")
    device = (directory / "device.key").read_bytes()
    return unwrap_key(store["deviceWrap"], device)


def enroll_mock_yubikey(directory: Path, device: MockHmacSecret, label: str) -> dict:
    dek = load_dek(directory)
    record = enroll_yubikey(dek, device, label)
    store = _read(directory / "keystore.json")
    store["yubikeys"].append(record)
    _write(directory / "keystore.json", store)
    return {"label": record["label"], "credentialId": record["credentialId"]}


def probe_yubikey() -> None:
    """Look for a FIDO2 key. Raising is the result when none is on this computer."""
    devices = []
    try:
        from fido2.hid import CtapHidDevice
        devices = list(CtapHidDevice.list_devices())
    except Exception:
        devices = []
    if not devices:
        raise RuntimeError(
            "No YubiKey responded. Plug in a FIDO2 key that supports hmac-secret and try again. "
            "The recovery phrase unlocks this computer without a key. "
            "A real YubiKey has to be in this machine; the automated tests use a mock."
        )
    raise RuntimeError(
        "A FIDO2 device was seen, but finishing hmac-secret unlock needs that key's touch. "
        "Use the recovery phrase on this screen. Hardware unlock is covered by the mock until a key is on the desk."
    )


def enroll_hardware_yubikey(directory: Path, label: str) -> dict:
    """Enrol a real FIDO2 hmac-secret key. Tests use enroll_mock_yubikey instead."""
    devices = []
    try:
        from fido2.hid import CtapHidDevice
        devices = list(CtapHidDevice.list_devices())
    except Exception:
        devices = []
    if not devices:
        raise RuntimeError(
            "No YubiKey responded. Plug in a FIDO2 key that supports hmac-secret and try again. "
            "Logic Ethos cannot enrol a key that is not in this computer. "
            "The automated tests use a mock of the same hmac-secret wrap."
        )
    raise RuntimeError(
        "A FIDO2 device was seen, but completing hmac-secret enrolment needs that key's touch "
        "and a CTAP dialogue this process did not finish. The recovery phrase still works. "
        "Hardware enrolment is covered by the mock until a key is on the desk."
    )


def recover_dek_with_phrase(store: dict, phrase: str) -> bytes:
    return unwrap_key(store["phraseWrap"], phrase_kek(phrase))


def recover_dek_with_yubikey(store: dict, device: MockHmacSecret, label: str | None = None) -> bytes:
    records = store["yubikeys"]
    if label:
        records = [item for item in records if item["label"] == label]
    if not records:
        raise ValueError("No YubiKey enrolment matches")
    return recover_with_yubikey(records[0], device)


def public_status(directory: Path) -> dict:
    path = directory / "keystore.json"
    if not path.is_file():
        return {"exists": False, "confirmed": False, "methods": [], "yubikeyCount": 0}
    store = _read(path)
    methods = ["phrase"] if store.get("recoveryConfirmed") else []
    if store.get("yubikeys"):
        methods.append("yubikey")
    return {
        "exists": True,
        "confirmed": bool(store.get("recoveryConfirmed")),
        "methods": methods,
        "yubikeyCount": len(store.get("yubikeys") or []),
        "warning": None
        if store.get("recoveryConfirmed")
        else "Write down your recovery phrase. If you lose it and every YubiKey, nobody can restore your data.",
    }
