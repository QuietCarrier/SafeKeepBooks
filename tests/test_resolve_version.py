#!/usr/bin/env python3
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import resolve_version as rv  # noqa: E402


RELEASES = [
    {"tag_name": "v15.124.5", "prerelease": False, "draft": False},
    {"tag_name": "v16.9.0", "prerelease": False, "draft": False},
    {"tag_name": "v16.54.0", "prerelease": False, "draft": False},
    {"tag_name": "v16.55.0-beta.1", "prerelease": True, "draft": False},
    {"tag_name": "nightly", "prerelease": False, "draft": False},
]


class ResolveTests(unittest.TestCase):
    def test_latest_is_highest_semver_not_github_order(self):
        self.assertEqual(rv.choose_version(RELEASES, "latest"), "v16.54.0")

    def test_track_major(self):
        self.assertEqual(rv.choose_version(RELEASES, "15"), "v15.124.5")
        self.assertEqual(rv.choose_version(RELEASES, "16"), "v16.54.0")

    def test_prerelease_and_non_semver_are_ignored(self):
        only_beta = [{"tag_name": "v16.0.0-rc.1", "prerelease": True, "draft": False}]
        with self.assertRaises(SystemExit):
            rv.choose_version(only_beta, "latest")

    def test_pin_beats_latest(self):
        edition = {"releaseTrack": "latest", "versions": {}, "apps": [
            {"name": "erpnext", "url": "https://github.com/frappe/erpnext", "branch": "auto"}
        ], "id": "t", "productName": "T"}
        tag, major, source = rv.decide_version(
            edition, cli=None, env=None, pin="v15.124.5", releases=RELEASES
        )
        self.assertEqual((tag, major, source), ("v15.124.5", 15, "pin"))

    def test_edition_pin_beats_repo_pin(self):
        edition = {"releaseTrack": "latest", "versions": {"erpnext": "v16.9.0"}, "apps": [
            {"name": "erpnext", "url": "https://github.com/frappe/erpnext", "branch": "auto"}
        ]}
        tag, major, source = rv.decide_version(
            edition, cli=None, env=None, pin="v15.124.5", releases=RELEASES
        )
        self.assertEqual(source, "edition")
        self.assertEqual(tag, "v16.9.0")
        self.assertEqual(major, 16)

    def test_cli_beats_edition(self):
        edition = {"versions": {"erpnext": "v16.9.0"}, "apps": []}
        tag, _, source = rv.decide_version(
            edition, cli="v16.54.0", env="v15.124.5", pin="v15.124.5", releases=RELEASES
        )
        self.assertEqual((tag, source), ("v16.54.0", "cli"))

    def test_auto_branch_follows_major(self):
        apps = rv.resolve_apps([
            {"name": "erpnext", "url": "https://github.com/frappe/erpnext", "branch": "auto"},
            {"name": "hrms", "url": "https://github.com/frappe/hrms", "branch": "auto"},
        ], 16)
        self.assertEqual(apps[1]["branch"], "version-16")

    def test_unsafe_branch_rejected(self):
        with self.assertRaises(SystemExit):
            rv.resolve_apps([
                {"name": "erpnext", "url": "https://github.com/frappe/erpnext", "branch": "version-16; rm -rf /"}
            ], 16)

    def test_frappe_constraint_parser(self):
        text = '[project]\nname="erpnext"\n\n[tool.bench.frappe-dependencies]\nfrappe = ">=16.55.0,<17.0.0"\n\n[tool.ruff]\n'
        self.assertEqual(rv.frappe_constraint(text), ">=16.55.0,<17.0.0")

    def test_numeric_sort_not_lexicographic(self):
        self.assertGreater(rv.parse_tag("v16.54.0"), rv.parse_tag("v16.9.0"))


class PinFileTests(unittest.TestCase):
    def test_null_pin_is_unpinned(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "config").mkdir()
            (root / "config" / "pin.json").write_text(json.dumps({"erpnext": None}))
            self.assertIsNone(rv.load_pin(root))


if __name__ == "__main__":
    unittest.main()
