"""Customer-held keys. Logic Ethos never sees the data key or the recovery phrase.

The data key is random. A 24-word BIP39 phrase wraps it, and each enrolled
YubiKey wraps the same key with FIDO2 hmac-secret. Either opens it. The wraps
are ciphertext and may be stored on the hub. The phrase and the hmac output
stay on the customer's devices.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import struct
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

WORDLIST = tuple((Path(__file__).resolve().parent / "english.txt").read_text().splitlines())
if len(WORDLIST) != 2048:
    raise RuntimeError("BIP39 English wordlist must contain 2048 words")

MAGIC = b"LEZK"
CHUNK = 256 * 1024
PHRASE_WARNING = (
    "If you lose this phrase and every enrolled YubiKey, nobody can recover your data. "
    "Logic Ethos cannot reset it."
)


def generate_dek() -> bytes:
    return os.urandom(32)


def generate_phrase() -> str:
    """24-word BIP39 mnemonic (256 bits of entropy plus an 8-bit checksum)."""
    entropy = os.urandom(32)
    return entropy_to_phrase(entropy)


def entropy_to_phrase(entropy: bytes) -> str:
    if len(entropy) not in (16, 20, 24, 28, 32):
        raise ValueError("BIP39 entropy must be 128, 160, 192, 224, or 256 bits")
    checksum_bits = len(entropy) * 8 // 32
    payload = entropy + bytes([hashlib.sha256(entropy).digest()[0]])
    bits = "".join(f"{byte:08b}" for byte in payload)
    bits = bits[: len(entropy) * 8 + checksum_bits]
    words = [WORDLIST[int(bits[i : i + 11], 2)] for i in range(0, len(bits), 11)]
    return " ".join(words)


def phrase_to_seed(phrase: str, passphrase: str = "") -> bytes:
    words = phrase.strip().split()
    if any(word not in WORDLIST for word in words) or len(words) not in (12, 15, 18, 21, 24):
        raise ValueError("Recovery phrase is not a valid BIP39 word list")
    indexes = [WORDLIST.index(word) for word in words]
    bit_len = len(words) * 11
    bits = "".join(f"{index:011b}" for index in indexes)
    checksum_bits = bit_len // 33
    entropy_bits = bit_len - checksum_bits
    entropy = int(bits[:entropy_bits], 2).to_bytes(entropy_bits // 8, "big")
    digest = hashlib.sha256(entropy).digest()
    expect = "".join(f"{byte:08b}" for byte in digest)[:checksum_bits]
    if bits[entropy_bits:] != expect:
        raise ValueError("Recovery phrase checksum does not match")
    return hashlib.pbkdf2_hmac("sha512", phrase.strip().encode(), f"mnemonic{passphrase}".encode(), 2048, 64)


def phrase_kek(phrase: str) -> bytes:
    return phrase_to_seed(phrase)[:32]


def wrap_key(dek: bytes, kek: bytes) -> dict:
    nonce = os.urandom(12)
    ciphertext = AESGCM(kek).encrypt(nonce, dek, b"logicethos-dek")
    return {"nonce": nonce.hex(), "ciphertext": ciphertext.hex()}


def unwrap_key(blob: dict, kek: bytes) -> bytes:
    return AESGCM(kek).decrypt(bytes.fromhex(blob["nonce"]), bytes.fromhex(blob["ciphertext"]), b"logicethos-dek")


def encrypt(dek: bytes, plaintext: bytes, aad: bytes) -> bytes:
    """Chunked AES-GCM. The hub sees only this byte string."""
    parts = [MAGIC, bytes([1]), struct.pack(">I", len(aad)), aad]
    for start in range(0, max(len(plaintext), 1), CHUNK):
        chunk = plaintext[start : start + CHUNK]
        if plaintext == b"" and start == 0:
            chunk = b""
        nonce = os.urandom(12)
        sealed = AESGCM(dek).encrypt(nonce, chunk, aad + struct.pack(">I", start))
        parts.append(nonce)
        parts.append(struct.pack(">I", len(sealed)))
        parts.append(sealed)
        if plaintext == b"":
            break
    return b"".join(parts)


def decrypt(dek: bytes, blob: bytes, aad: bytes) -> bytes:
    if not blob.startswith(MAGIC) or blob[4] != 1:
        raise ValueError("Not a Logic Ethos encrypted object")
    aad_len = struct.unpack(">I", blob[5:9])[0]
    stored_aad = blob[9 : 9 + aad_len]
    if stored_aad != aad:
        raise ValueError("Encrypted object is not the kind we expected")
    offset = 9 + aad_len
    out = []
    start = 0
    while offset < len(blob):
        nonce = blob[offset : offset + 12]
        offset += 12
        length = struct.unpack(">I", blob[offset : offset + 4])[0]
        offset += 4
        sealed = blob[offset : offset + length]
        offset += length
        out.append(AESGCM(dek).decrypt(nonce, sealed, aad + struct.pack(">I", start)))
        start += CHUNK
    return b"".join(out)


def b64_json(payload: dict) -> bytes:
    return json.dumps(payload, sort_keys=True).encode()


class MockHmacSecret:
    """Stand-in for a YubiKey FIDO2 hmac-secret extension.

    A real key computes HMAC-SHA256 inside the device. This mock does the same
    arithmetic so enrolment of several keys can be tested without hardware.
    """

    def __init__(self) -> None:
        self._secrets: dict[bytes, bytes] = {}

    def enroll(self, label: str) -> dict:
        credential_id = os.urandom(16)
        secret = os.urandom(32)
        salt = os.urandom(32)
        mac = hmac.new(secret, salt, hashlib.sha256).digest()
        self._secrets[credential_id] = secret
        return {
            "label": label,
            "credentialId": credential_id.hex(),
            "salt": salt.hex(),
            "hmac": mac.hex(),
        }

    def recover(self, credential_id_hex: str, salt_hex: str) -> bytes:
        secret = self._secrets[bytes.fromhex(credential_id_hex)]
        return hmac.new(secret, bytes.fromhex(salt_hex), hashlib.sha256).digest()


def enroll_yubikey(dek: bytes, device: MockHmacSecret, label: str) -> dict:
    enrolled = device.enroll(label)
    wrapped = wrap_key(dek, bytes.fromhex(enrolled["hmac"]))
    return {
        "label": enrolled["label"],
        "credentialId": enrolled["credentialId"],
        "salt": enrolled["salt"],
        "wrap": wrapped,
    }


def recover_with_yubikey(record: dict, device: MockHmacSecret) -> bytes:
    kek = device.recover(record["credentialId"], record["salt"])
    return unwrap_key(record["wrap"], kek)
