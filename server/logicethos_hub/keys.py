"""Per-customer secrets, sealed with the hub master key.

The master key never leaves the hub. Each customer's volume passphrase and
replication password are sealed with AES-GCM. Destroying the sealed file is
the crypto-shred: gocryptfs ciphertext stays on disk and cannot be opened.
"""

from __future__ import annotations

import os
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MASTER_NAME = "master.key"


def master_path(hub: Path) -> Path:
    return hub / MASTER_NAME


def load_or_create_master(hub: Path) -> bytes:
    path = master_path(hub)
    if path.is_file():
        key = path.read_bytes()
        if len(key) != 32:
            raise RuntimeError(f"{path} is not a 32-byte master key")
        return key
    hub.mkdir(parents=True, exist_ok=True)
    key = os.urandom(32)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(fd, key)
    finally:
        os.close(fd)
    os.chmod(path, 0o600)
    return key


def seal(master: bytes, plaintext: bytes) -> bytes:
    nonce = os.urandom(12)
    return nonce + AESGCM(master).encrypt(nonce, plaintext, None)


def open_sealed(master: bytes, blob: bytes) -> bytes:
    if len(blob) < 13:
        raise ValueError("sealed blob is too short")
    nonce, ciphertext = blob[:12], blob[12:]
    return AESGCM(master).decrypt(nonce, ciphertext, None)


def shred_file(path: Path) -> None:
    """Overwrite then unlink. The ciphertext this key opened is then unreadable."""
    if not path.exists():
        return
    size = max(path.stat().st_size, 32)
    with path.open("r+b") as handle:
        handle.write(os.urandom(size))
        handle.flush()
        os.fsync(handle.fileno())
    path.unlink()
