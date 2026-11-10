#!/usr/bin/env bash
# Build the SafeKeepBooks desktop runtime from an edition manifest.
# Resolves the latest stable ERPNext tag unless a version is pinned.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
EDITION="$ROOT/editions/logic-ethos-uk.json"
VERSION_OVERRIDE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --edition) EDITION="$2"; shift 2 ;;
    --erpnext-version) VERSION_OVERRIDE="$2"; shift 2 ;;
    -h|--help)
      echo "Usage: scripts/build.sh [--edition FILE] [--erpnext-version vX.Y.Z]"
      exit 0
      ;;
    *) echo "Unknown argument $1" >&2; exit 2 ;;
  esac
done

if [[ ! -f "$EDITION" ]]; then
  echo "Edition not found: $EDITION" >&2
  exit 1
fi

if docker info >/dev/null 2>&1; then
  DOCKER=(docker)
elif sudo docker info >/dev/null 2>&1; then
  DOCKER=(sudo docker)
else
  echo "Docker is required on the build machine. Customers do not need it." >&2
  exit 1
fi

mkdir -p "$ROOT/build"
RESOLVED="$ROOT/build/resolved.json"
resolve_args=(--edition "$EDITION" --out "$RESOLVED" --root "$ROOT")
if [[ -n "$VERSION_OVERRIDE" ]]; then
  resolve_args+=(--erpnext-version "$VERSION_OVERRIDE")
fi
python3 "$ROOT/scripts/resolve_version.py" "${resolve_args[@]}"

STAGE="$ROOT/build/context"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp "$ROOT/runtime/Dockerfile" \
   "$ROOT/runtime/entrypoint.sh" \
   "$ROOT/runtime/appliance.py" \
   "$ROOT/runtime/render_config.py" \
   "$ROOT/runtime/install_extra_apps.py" \
   "$STAGE/"
cp "$EDITION" "$STAGE/edition.json"
python3 - "$RESOLVED" "$STAGE/extra-apps.json" <<'PY'
import json, sys
from pathlib import Path
resolved = json.loads(Path(sys.argv[1]).read_text())
extra = []
for app in resolved["apps"]:
    url = app["url"].rstrip("/").removesuffix(".git").lower()
    if app["name"] == "frappe":
        continue
    if app["name"] == "erpnext" and url.endswith("github.com/frappe/erpnext"):
        continue
    extra.append(app)
Path(sys.argv[2]).write_text(json.dumps(extra, indent=2) + "\n")
print(f"Extra apps to compile into the image: {len(extra)}")
PY

VER="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["erpnext"])' "$RESOLVED")"
EDITION_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$EDITION")"
IMAGE="safekeepbooks:${VER}-${EDITION_ID}"
BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "Building $IMAGE"
"${DOCKER[@]}" build --network=host \
  --build-arg "ERPNEXT_VERSION=${VER}" \
  --build-arg "EDITION_ID=${EDITION_ID}" \
  --build-arg "BUILT_AT=${BUILT_AT}" \
  -t "$IMAGE" \
  "$STAGE"

echo "$IMAGE" > "$ROOT/build/image-name"

TAR="$ROOT/build/logicethos-runtime.tar"
rm -rf "$ROOT/build/rootfs"
CID="$("${DOCKER[@]}" create "$IMAGE")"
"${DOCKER[@]}" export "$CID" > "$TAR"
"${DOCKER[@]}" rm "$CID" >/dev/null
# The exported tar is the runtime. Drop the image before expanding it so a
# small build disk is not holding both. CI sets these; a local build keeps
# the image and the unpacked rootfs.
if [[ "${LOGICETHOS_DISCARD_IMAGE:-}" == "1" ]]; then
  "${DOCKER[@]}" rmi "$IMAGE" >/dev/null || true
  "${DOCKER[@]}" builder prune -af >/dev/null || true
fi
if [[ "${LOGICETHOS_SKIP_ROOTFS:-}" == "1" ]]; then
  tar -xOf "$TAR" opt/logicethos/VERSION > "$ROOT/build/VERSION"
else
  mkdir -p "$ROOT/build/rootfs"
  tar -C "$ROOT/build/rootfs" -xf "$TAR"
  # Record the baked version next to the rootfs for the desktop shell and upgrades.
  cp "$ROOT/build/rootfs/opt/logicethos/VERSION" "$ROOT/build/VERSION"
fi
python3 - "$RESOLVED" "$ROOT/build/VERSION" <<'PY'
import json, sys
from pathlib import Path
resolved_path, version_path = map(Path, sys.argv[1:])
resolved = json.loads(resolved_path.read_text())
for line in version_path.read_text().splitlines():
    if "=" not in line:
        continue
    key, value = line.split("=", 1)
    resolved[key.strip()] = value.strip()
resolved_path.write_text(json.dumps(resolved, indent=2) + "\n")
print(version_path.read_text())
PY

if command -v zstd >/dev/null 2>&1; then
  zstd -T0 -3 -f "$TAR" -o "$ROOT/build/logicethos-runtime.tar.zst"
fi

if [[ "${LOGICETHOS_SKIP_ROOTFS:-}" == "1" ]]; then
  echo "Runtime archive ready: $ROOT/build/logicethos-runtime.tar.zst"
else
  echo "Runtime ready: $ROOT/build/rootfs"
fi
echo "Image: $IMAGE"
