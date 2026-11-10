#!/usr/bin/env python3
import json
import sys
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from logicethos_hub import keys, models  # noqa: E402
from logicethos_hub.models import utcnow  # noqa: E402
from laptop_agent import build_local_status  # noqa: E402


class KeyTests(unittest.TestCase):
    def test_seal_round_trip_and_shred(self):
        with tempfile.TemporaryDirectory() as tmp:
            hub = Path(tmp)
            master = keys.load_or_create_master(hub)
            blob = keys.seal(master, b'{"volumePassphrase":"abc"}')
            self.assertEqual(keys.open_sealed(master, blob), b'{"volumePassphrase":"abc"}')
            sealed = hub / "secret.sealed"
            sealed.write_bytes(blob)
            keys.shred_file(sealed)
            self.assertFalse(sealed.exists())
            with self.assertRaises(Exception):
                keys.open_sealed(os_urandom_master(), blob)

    def test_two_customers_do_not_share_a_sealed_secret(self):
        master = os_urandom_master()
        alpha = keys.seal(master, b"alpha-secret")
        beta = keys.seal(master, b"beta-secret")
        self.assertNotEqual(alpha, beta)
        self.assertEqual(keys.open_sealed(master, alpha), b"alpha-secret")
        self.assertEqual(keys.open_sealed(master, beta), b"beta-secret")


class RetentionTests(unittest.TestCase):
    def test_warns_only_when_offline_near_the_binlog_limit(self):
        now = utcnow()
        recent = now - timedelta(days=2)
        stale = now - timedelta(days=13)
        self.assertIsNone(models.offline_warning(recent, now=now, connected=False))
        self.assertIsNone(models.offline_warning(stale, now=now, connected=True))
        message = models.offline_warning(stale, now=now, connected=False)
        self.assertIn("13 days", message)
        self.assertIn("14 days", message)

    def test_agent_puts_the_warning_in_cloud_status(self):
        pairing = {"customerId": "harbour", "binlogRetentionDays": 14, "warnOfflineDays": 12}
        stale = (utcnow() - timedelta(days=13)).strftime("%Y-%m-%dT%H:%M:%SZ")
        status = build_local_status(
            pairing,
            connection="offline",
            remote={"lastSeen": stale},
            error="Tunnel is not running",
            synced=None,
        )
        self.assertEqual(status["connection"], "offline")
        self.assertIn("13 days", status["warning"])


def os_urandom_master() -> bytes:
    import os
    return os.urandom(32)


if __name__ == "__main__":
    unittest.main()
