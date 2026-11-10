#!/usr/bin/env python3
"""Resolve the ERPNext tag to build, and the git branch for each app.

Order, first match wins:
  1. --erpnext-version or LOGICETHOS_ERPNEXT_VERSION
  2. edition.versions.erpnext
  3. config/pin.json "erpnext"
  4. newest stable GitHub release on edition.releaseTrack

"latest" (the default track) is the highest stable semver, not GitHub's
"latest" pointer. A v15 patch published after a v16 release must not
downgrade the product. Set releaseTrack to "15" or "16" to stay on a line.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

TAG_RE = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")
BRANCH_RE = re.compile(r"^[\w./-]{1,80}$")
URL_RE = re.compile(r"^https://[^\s]+$")


def parse_tag(tag: str):
    match = TAG_RE.fullmatch(tag or "")
    if not match:
        return None
    return tuple(int(part) for part in match.groups())


def choose_version(releases: list[dict], track: str) -> str:
    """Pick the highest stable semver. `track` is "latest" or a major number."""
    best = None
    best_tag = None
    want_major = None if track in (None, "", "latest", "stable") else int(track)
    for release in releases:
        if release.get("draft") or release.get("prerelease"):
            continue
        tag = release.get("tag_name") or ""
        parsed = parse_tag(tag)
        if parsed is None:
            continue
        if want_major is not None and parsed[0] != want_major:
            continue
        if best is None or parsed > best:
            best = parsed
            best_tag = tag
    if best_tag is None:
        raise SystemExit(f"No stable ERPNext release matched track {track!r}")
    return best_tag


def fetch_releases(repo: str = "frappe/erpnext") -> list[dict]:
    found: list[dict] = []
    for page in range(1, 6):
        url = f"https://api.github.com/repos/{repo}/releases?per_page=100&page={page}"
        request = urllib.request.Request(
            url,
            headers={
                "User-Agent": "safekeepbooks-build",
                "Accept": "application/vnd.github+json",
            },
        )
        with urllib.request.urlopen(request, timeout=30) as response:
            batch = json.loads(response.read().decode())
        if not isinstance(batch, list) or not batch:
            break
        found.extend(batch)
        if len(batch) < 100:
            break
    return found


def frappe_constraint(pyproject: str) -> str | None:
    section = re.search(
        r"\[tool\.bench\.frappe-dependencies\](.*?)(\n\[|\Z)",
        pyproject,
        re.S,
    )
    blob = section.group(1) if section else pyproject
    match = re.search(r'frappe\s*=\s*"([^"]+)"', blob)
    return match.group(1) if match else None


def fetch_frappe_constraint(tag: str) -> str | None:
    url = f"https://raw.githubusercontent.com/frappe/erpnext/{tag}/pyproject.toml"
    request = urllib.request.Request(url, headers={"User-Agent": "safekeepbooks-build"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            text = response.read().decode()
    except Exception as exc:  # network is optional once a tag is chosen
        print(f"warning: could not read Frappe constraint for {tag}: {exc}", file=sys.stderr)
        return None
    return frappe_constraint(text)


def resolve_apps(apps: list[dict], major: int) -> list[dict]:
    resolved = []
    for app in apps:
        name = app.get("name") or ""
        url = app.get("url") or ""
        branch = app.get("branch") or "auto"
        if not name or not URL_RE.match(url):
            raise SystemExit(f"App {name!r} needs an https url, got {url!r}")
        if branch == "auto":
            branch = f"version-{major}"
        if not BRANCH_RE.fullmatch(branch):
            raise SystemExit(f"Unsafe branch name for {name}: {branch!r}")
        resolved.append({"name": name, "url": url, "branch": branch})
    if not any(app["name"] == "erpnext" for app in resolved):
        raise SystemExit("Edition apps must include erpnext")
    return resolved


def load_pin(root: Path) -> str | None:
    pin_path = root / "config" / "pin.json"
    if not pin_path.is_file():
        return None
    pin = json.loads(pin_path.read_text())
    value = pin.get("erpnext")
    return value or None


def decide_version(edition: dict, *, cli: str | None, env: str | None, pin: str | None, releases):
    if cli:
        source = "cli"
        tag = cli
    elif env:
        source = "env"
        tag = env
    elif edition.get("versions", {}).get("erpnext"):
        source = "edition"
        tag = edition["versions"]["erpnext"]
    elif pin:
        source = "pin"
        tag = pin
    else:
        source = "github-latest-stable"
        tag = choose_version(releases, str(edition.get("releaseTrack") or "latest"))
    parsed = parse_tag(tag)
    if parsed is None:
        raise SystemExit(f"ERPNext version must look like v16.54.0, got {tag!r}")
    return tag, parsed[0], source


def build_resolved(edition: dict, tag: str, major: int, source: str, constraint: str | None) -> dict:
    return {
        "erpnext": tag,
        "major": major,
        "branch": f"version-{major}",
        "frappeConstraint": constraint,
        "source": source,
        "edition": edition.get("id"),
        "productName": edition.get("productName"),
        "resolvedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "apps": resolve_apps(edition.get("apps") or [], major),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Resolve the books application version for a SafeKeepBooks edition")
    parser.add_argument("--edition", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--root", default=".")
    parser.add_argument("--erpnext-version", default=None)
    parser.add_argument("--fixture", help="JSON file of GitHub release objects, for tests and offline pins")
    args = parser.parse_args()

    edition = json.loads(Path(args.edition).read_text())
    root = Path(args.root)
    cli = args.erpnext_version or None
    env = os.environ.get("LOGICETHOS_ERPNEXT_VERSION") or None
    pin = load_pin(root)
    needs_network = not (cli or env or (edition.get("versions") or {}).get("erpnext") or pin)
    releases = None
    if needs_network or args.fixture:
        if args.fixture:
            releases = json.loads(Path(args.fixture).read_text())
        elif needs_network:
            releases = fetch_releases()
    tag, major, source = decide_version(
        edition, cli=cli, env=env, pin=pin, releases=releases or []
    )
    constraint = None
    if not args.fixture:
        constraint = fetch_frappe_constraint(tag)
    resolved = build_resolved(edition, tag, major, source, constraint)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(resolved, indent=2) + "\n")
    print(f"{resolved['productName']}: ERPNext {tag} ({source}), Frappe constraint {constraint or 'unknown'}")


if __name__ == "__main__":
    main()
