#!/usr/bin/env python3
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "runtime"))
import appliance  # noqa: E402
import render_config  # noqa: E402

EDITION = json.loads((ROOT / "editions" / "logic-ethos-uk.json").read_text())


class RenderTests(unittest.TestCase):
    def test_default_edition_enables_replication_ready_binlog(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = render_config.build_runtime_config(EDITION, Path(tmp))
        cnf = bundle["mariadb_cnf"]
        self.assertIn("binlog-format = ROW", cnf)
        self.assertIn("log-bin\n", cnf)
        self.assertIn("log-basename = logicethos", cnf)
        self.assertIn("binlog-expire-logs-seconds = 1209600", cnf)
        self.assertIn("gtid-strict-mode = ON", cnf)
        self.assertIn("log-slave-updates = ON", cnf)
        self.assertIn("innodb-flush-log-at-trx-commit = 1", cnf)
        self.assertIn("sync-binlog = 1", cnf)
        self.assertIn("innodb-doublewrite = 1", cnf)
        self.assertIn("bind-address = 127.0.0.1", cnf)
        self.assertIn("character-set-server = utf8mb4", cnf)
        self.assertRegex(cnf, r"server-id = [1-9][0-9]*")
        self.assertNotIn("allkeys-lru", bundle["redis_conf"])
        self.assertIn("appendonly yes", bundle["redis_conf"])
        self.assertIn("requirepass ", bundle["redis_conf"])
        common = bundle["common_site_config"]
        self.assertTrue(common["serve_default_site"])
        self.assertTrue(common["redis_cache"].startswith("redis://:"))
        self.assertTrue(common["redis_cache"].endswith("/0"))
        self.assertIn("proxy_pass http://unix:/run/socketio.sock:;", bundle["nginx_conf"])
        self.assertIn("listen 127.0.0.1:18420", bundle["nginx_conf"])
        self.assertEqual(common["db_host"], "127.0.0.1")
        self.assertEqual(common["db_port"], 18422)
        self.assertIn("port = 18422", cnf)
        self.assertNotIn("3306", cnf)
        self.assertNotIn("3306", json.dumps(common))

    def test_server_id_is_stable_across_renders(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            first = render_config.build_runtime_config(EDITION, data)["server_id"]
            second = render_config.build_runtime_config(EDITION, data)["server_id"]
        self.assertEqual(first, second)

    def test_override_server_id_and_pool(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = render_config.build_runtime_config(
                EDITION,
                Path(tmp),
                {"mariadb": {"serverId": 42, "innodbBufferPoolSize": "128M"}},
            )
        self.assertEqual(bundle["server_id"], 42)
        self.assertIn("innodb-buffer-pool-size = 128M", bundle["mariadb_cnf"])
        self.assertIn("server-id = 42", bundle["mariadb_cnf"])

    def test_rejects_statement_binlog(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                render_config.build_runtime_config(
                    EDITION, Path(tmp), {"mariadb": {"binlog": {"format": "STATEMENT"}}}
                )

    def test_port_collision(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                render_config.build_runtime_config(
                    EDITION, Path(tmp), {"server": {"gunicornPort": 18420}}
                )

    def test_shell_exports_quote_passwords(self):
        text = render_config.shell_exports({"MARIADB_ROOT_PASSWORD": "a'b c"})
        self.assertIn("export MARIADB_ROOT_PASSWORD=", text)
        self.assertNotIn("export MARIADB_ROOT_PASSWORD=a'b c\n", text)


class ApplianceTests(unittest.TestCase):
    def test_release_identity_ignores_build_time(self):
        a = appliance.release_identity({"edition": "logic-ethos-uk", "erpnext": "v16.54.0", "frappe": "16.55.2", "built": "t1"})
        b = appliance.release_identity({"edition": "logic-ethos-uk", "erpnext": "v16.54.0", "frappe": "16.55.2", "built": "t2"})
        c = appliance.release_identity({"edition": "logic-ethos-uk", "erpnext": "v16.55.0", "frappe": "16.55.2", "built": "t1"})
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)

    def test_migration_action(self):
        self.assertEqual(appliance.migration_action(False, None, "a|b|c"), "none")
        self.assertEqual(appliance.migration_action(True, None, "a|b|c"), "migrate")
        self.assertEqual(appliance.migration_action(True, "a|b|c", "a|b|c"), "none")
        self.assertEqual(appliance.migration_action(True, "old", "a|b|c"), "migrate")

    def test_new_site_writes_apps_txt_before_bench(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            sites = data / "sites"
            bench = data / "bench"
            (bench / "apps" / "frappe").mkdir(parents=True)
            (bench / "apps" / "erpnext").mkdir()
            (data / "secrets").mkdir()
            (data / "secrets" / "mariadb-root-password").write_text("secret\n")
            sites.mkdir()
            (sites / "common_site_config.json").write_text('{"db_port": 18422}\n')
            (data / "setup-request.json").write_text(json.dumps({
                "fullName": "Administrator",
                "email": "admin@localhost",
                "password": "correct-horse",
            }))
            edition = data / "edition.json"
            edition.write_text(json.dumps({"site": {"name": "frontend"}}))
            seen = {}

            def fake_run(cmd, log_path, **kwargs):
                seen["apps"] = (sites / "apps.txt").read_text().split()
                seen["cmd"] = cmd[0]
                raise RuntimeError("stop-after-bench")

            original_run = appliance.run_cmd
            original_bench = appliance.BENCH
            original_sql = appliance.mariadb_exec
            appliance.run_cmd = fake_run
            appliance.BENCH = bench
            appliance.mariadb_exec = lambda *_args, **_kwargs: None
            try:
                with self.assertRaisesRegex(RuntimeError, "stop-after-bench"):
                    appliance.run_setup(data, sites, edition)
            finally:
                appliance.run_cmd = original_run
                appliance.BENCH = original_bench
                appliance.mariadb_exec = original_sql
        self.assertEqual(seen["cmd"], "bench")
        self.assertEqual(seen["apps"], ["frappe", "erpnext"])

    def test_login_password_is_passed_unchanged_and_not_written_into_the_script(self):
        password = "p@ss 'w0rd\" $ \\ üñícode"
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            sites = data / "sites" / "frontend"
            sites.mkdir(parents=True)
            (sites / "site_config.json").write_text("{}\n")
            (data / "generated").mkdir()
            (data / "generated" / "ports.json").write_text('{"webUrl": "http://127.0.0.1:18420"}\n')
            captured = {}

            def fake_run(cmd, log_path, **kwargs):
                captured["cmd"] = cmd
                captured["env"] = kwargs.get("extra_env")
                captured["script"] = cmd[-1] if cmd else ""

            original = appliance.run_cmd
            appliance.run_cmd = fake_run
            try:
                appliance.apply_admin_profile(
                    data / "sites",
                    "frontend",
                    {"site": {"country": "United Kingdom"}},
                    "Stuart",
                    "Stuart@Stu.org.uk",
                    password,
                )
            finally:
                appliance.run_cmd = original
        profile = json.loads(captured["env"]["LOGICETHOS_PROFILE"])
        self.assertEqual(profile["password"], password)
        self.assertEqual(profile["email"], "Stuart@Stu.org.uk")
        self.assertNotIn(password, captured["script"])
        self.assertIn("update_password", captured["script"])
        self.assertIn('frappe.get_doc("User", "Administrator")', captured["script"])
        self.assertNotIn("user.email = profile", captured["script"])

    def test_prune_keeps_newest_groups(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for stamp, mtime in (("20260101_000000", 10), ("20260201_000000", 20), ("20260301_000000", 30)):
                db = folder / f"{stamp}-frontend-database.sql.gz"
                files = folder / f"{stamp}-frontend-files.tar"
                db.write_text("db")
                files.write_text("files")
                os_utime(db, mtime)
                os_utime(files, mtime)
            appliance.prune_backups(folder, 2)
            names = sorted(path.name for path in folder.iterdir())
        self.assertEqual(
            names,
            [
                "20260201_000000-frontend-database.sql.gz",
                "20260201_000000-frontend-files.tar",
                "20260301_000000-frontend-database.sql.gz",
                "20260301_000000-frontend-files.tar",
            ],
        )

    def test_backup_status_round_trip_and_interrupted_flag(self):
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)
            sites = data / "sites"
            (sites / "frontend" / "private" / "backups").mkdir(parents=True)
            status = data / "backup-status.json"
            appliance.write_backup_status(status, provider="local", lastBackupAt="2026-11-01T00:00:00Z", running=True, lastError=None, lastBackupPath=None)
            appliance.seed_backup_status(data, sites, "frontend")
            saved = json.loads(status.read_text())
        self.assertFalse(saved["running"])
        self.assertEqual(saved["lastBackupAt"], "2026-11-01T00:00:00Z")
        self.assertIn("interrupted", saved["lastError"])


def os_utime(path: Path, when: int) -> None:
    import os
    os.utime(path, (when, when))


if __name__ == "__main__":
    unittest.main()
