#!/usr/bin/env python3
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from logicethos_zk.crypto import (  # noqa: E402
    MockHmacSecret,
    decrypt,
    encrypt,
    enroll_yubikey,
    entropy_to_phrase,
    generate_dek,
    phrase_kek,
    phrase_to_seed,
    recover_with_yubikey,
    unwrap_key,
    wrap_key,
)
from logicethos_zk.keystore import (  # noqa: E402
    confirm_ceremony,
    enroll_mock_yubikey,
    quiz,
    recover_dek_with_phrase,
    recover_dek_with_yubikey,
    start_ceremony,
)
from logicethos_zk.devices import add_device, authorized_keys_text, remove_device  # noqa: E402
from logicethos_zk.store import plaintext_leaks, put_object  # noqa: E402


class PhraseTests(unittest.TestCase):
    def test_bip39_official_vector(self):
        entropy = bytes(16)
        phrase = entropy_to_phrase(entropy)
        self.assertEqual(
            phrase,
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
        )
        # The published vector uses the passphrase "TREZOR". The app uses an empty passphrase.
        seed = phrase_to_seed(phrase, "TREZOR")
        self.assertEqual(
            seed.hex(),
            "c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04",
        )

    def test_phrase_or_either_yubikey_opens_the_same_key(self):
        dek = generate_dek()
        phrase = entropy_to_phrase(b"\x11" * 32)
        phrase_wrap = wrap_key(dek, phrase_kek(phrase))
        device = MockHmacSecret()
        first = enroll_yubikey(dek, device, "Desk key")
        second = enroll_yubikey(dek, device, "Home key")
        self.assertEqual(unwrap_key(phrase_wrap, phrase_kek(phrase)), dek)
        self.assertEqual(recover_with_yubikey(first, device), dek)
        self.assertEqual(recover_with_yubikey(second, device), dek)

    def test_ciphertext_hides_a_marker_and_round_trips(self):
        dek = generate_dek()
        marker = b"CUSTOMER-PLAINTEXT-MARKER"
        blob = encrypt(dek, marker, b"attach")
        self.assertNotIn(marker, blob)
        self.assertEqual(decrypt(dek, blob, b"attach"), marker)


class CeremonyTests(unittest.TestCase):
    def test_confirm_shreds_the_phrase_and_yubikey_still_works(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            started = start_ceremony(directory)
            words = started["words"]
            questions = quiz(directory)
            confirm_ceremony(directory, {str(item["index"]): words[item["index"]] for item in questions})
            self.assertFalse((directory / "pending-phrase").exists())
            store = json.loads((directory / "keystore.json").read_text())
            self.assertTrue(store["recoveryConfirmed"])
            self.assertNotIn(" ".join(words), json.dumps(store))
            device = MockHmacSecret()
            enroll_mock_yubikey(directory, device, "Spare key")
            store = json.loads((directory / "keystore.json").read_text())
            self.assertEqual(recover_dek_with_phrase(store, " ".join(words)), recover_dek_with_yubikey(store, device))


class DeviceTests(unittest.TestCase):
    def test_two_computers_and_revoking_one(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            keys = []
            for name in ("shop", "home"):
                path = folder / name
                subprocess.run(["ssh-keygen", "-t", "ed25519", "-f", str(path), "-N", "", "-q"], check=True)
                keys.append(Path(str(path) + ".pub").read_text())
        devices, first = add_device([], keys[0], "Shop")
        devices, second = add_device(devices, keys[1], "Home")
        text = authorized_keys_text(devices)
        self.assertEqual(text.count("restrict ssh-ed25519"), 2)
        self.assertNotIn("BEGIN OPENSSH PRIVATE", text)
        remaining = remove_device(devices, first["id"])
        self.assertEqual([item["id"] for item in remaining], [second["id"]])
        self.assertNotIn(first["publicKey"], authorized_keys_text(remaining))


class StoreTests(unittest.TestCase):
    def test_quota_and_no_plaintext(self):
        with tempfile.TemporaryDirectory() as tmp:
            hub = Path(tmp)
            marker = b"VISIBLE-BOOKS"
            blob = encrypt(generate_dek(), marker, b"base")
            put_object(hub, "alpha", "base", blob)
            self.assertFalse(plaintext_leaks(hub, "alpha", "VISIBLE-BOOKS"))
            from logicethos_zk.store import load_meta, save_meta
            meta = load_meta(hub, "alpha")
            meta["quota"] = meta["bytesUsed"]
            save_meta(hub, "alpha", meta)
            with self.assertRaises(RuntimeError):
                put_object(hub, "alpha", "binlog", b"more-ciphertext")


if __name__ == "__main__":
    unittest.main()
