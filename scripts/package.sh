#!/usr/bin/env bash
# Package the desktop shell. On Linux this also builds a .deb, an AppImage,
# and a tarball installer that carries the runtime rootfs.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EDITION="${1:-$ROOT/editions/logic-ethos-uk.json}"
if [[ "$EDITION" != /* ]]; then
  EDITION="$ROOT/$EDITION"
fi
if ! command -v cargo >/dev/null 2>&1; then
  echo "Rust is required to build the key tool." >&2
  exit 1
fi
(cd "$ROOT/keys-rs" && cargo build --release)
cd "$ROOT/desktop"
mkdir -p resources
cp "$EDITION" resources/edition.json

if [[ ! -d node_modules/electron ]]; then
  npm install --save-dev electron electron-builder
fi

# The published tag is the version customers see. package.json is the fallback
# for a local package that is not a tag build.
VERSION="$(node -p "require('./package.json').version")"
if [[ "${GITHUB_REF_NAME:-}" == v* ]]; then
  VERSION="${GITHUB_REF_NAME#v}"
fi
BUILDER_ARGS=(--config electron-builder.yml -c.extraMetadata.version="$VERSION")
# A v*-debug* tag is a fast check for the owner: Linux AppImage only.
APPIMAGE_ONLY=0
case "${GITHUB_REF_NAME:-}" in
  *-debug*) APPIMAGE_ONLY=1 ;;
esac
if [[ "${LOGICETHOS_APPIMAGE_ONLY:-}" == "1" ]]; then
  APPIMAGE_ONLY=1
fi

# electron-builder 25 embeds an AppImage runtime that dlopen()s libfuse.so.2.
# Ubuntu 22.04 and newer do not install that library. The static type-2 runtime
# links libfuse itself and mounts through /dev/fuse from fuse3.
embed_static_appimage_runtime() {
  local appimage="$1"
  local machine
  machine="$(uname -m)"
  local runtime_name="runtime-${machine}"
  local runtime="$ROOT/build/appimage-runtime/${runtime_name}"
  local url="https://github.com/AppImage/type2-runtime/releases/download/20251108/${runtime_name}"
  mkdir -p "$(dirname "$runtime")"
  if [[ ! -s "$runtime" ]]; then
    curl -fsSL -o "$runtime.partial" "$url"
    mv "$runtime.partial" "$runtime"
  fi
  python3 - "$appimage" "$runtime" <<'PY'
import os
import struct
import sys
appimage, runtime = sys.argv[1:]
with open(appimage, "rb") as handle:
    payload = handle.read()
offset = None
start = 0
while True:
    found = payload.find(b"hsqs", start)
    if found < 0 or found + 32 > len(payload):
        break
    major, minor = struct.unpack_from("<HH", payload, found + 28)
    block = struct.unpack_from("<I", payload, found + 12)[0]
    if major == 4 and minor == 0 and block in (4096, 8192, 16384, 32768, 65536, 131072):
        offset = found
        break
    start = found + 4
if offset is None:
    raise SystemExit(f"No squashfs v4 payload in {appimage}")
with open(runtime, "rb") as handle:
    runtime_bytes = handle.read()
if not runtime_bytes.startswith(b"\x7fELF"):
    raise SystemExit(f"{runtime} is not an ELF runtime")
tmp = appimage + ".static"
with open(tmp, "wb") as handle:
    handle.write(runtime_bytes)
    handle.write(payload[offset:])
os.chmod(tmp, 0o755)
os.replace(tmp, appimage)
print(f"Embedded static AppImage runtime at {appimage} (squashfs offset {offset})")
PY
}

node --test "$ROOT/tests/packaged-resources.test.js"

case "$(uname -s)" in
  Linux)
    shopt -s nullglob
    rm -f "$ROOT/dist/"*.AppImage
    if [[ "$APPIMAGE_ONLY" == "1" ]]; then
      npx electron-builder --linux AppImage "${BUILDER_ARGS[@]}"
    else
      npx electron-builder --linux dir deb AppImage "${BUILDER_ARGS[@]}"
    fi
    appimages=("$ROOT/dist/"*.AppImage)
    if [[ ${#appimages[@]} -eq 0 ]]; then
      echo "electron-builder did not write an AppImage" >&2
      exit 1
    fi
    for appimage in "${appimages[@]}"; do
      embed_static_appimage_runtime "$appimage"
      renamed="$ROOT/dist/MySecureERP-${VERSION}-$(uname -m).AppImage"
      if [[ "$appimage" != "$renamed" ]]; then
        mv -f "$appimage" "$renamed"
      fi
      echo "AppImage: $renamed"
    done
    if [[ "$APPIMAGE_ONLY" == "1" ]]; then
      echo "Debug package: AppImage only."
      exit 0
    fi
    STAGE="$ROOT/dist/mysecureerp-linux-installer"
    rm -rf "$STAGE"
    mkdir -p "$STAGE"
    cp -a "$ROOT/dist/linux-unpacked" "$STAGE/app"
    cp "$ROOT/scripts/install-linux.sh" "$STAGE/install-linux.sh"
    cp "$EDITION" "$STAGE/edition.json"
    if [[ -f "$ROOT/desktop/assets/icon.png" ]]; then
      cp "$ROOT/desktop/assets/icon.png" "$STAGE/mysecureerp.png"
    fi
    chmod +x "$STAGE/install-linux.sh"
    # The customer tarball carries the compressed runtime. A checkout of the
    # extracted rootfs is enough locally; CI has only the archive.
    if [[ -d "$ROOT/build/rootfs" || -f "$ROOT/build/logicethos-runtime.tar.zst" || -f "$ROOT/build/logicethos-runtime.tar" ]]; then
      mkdir -p "$STAGE/runtime"
      # The installer keeps the rootfs as a tar so unpacking the installer is one stream.
      if [[ -f "$ROOT/build/logicethos-runtime.tar.zst" ]]; then
        cp "$ROOT/build/logicethos-runtime.tar.zst" "$STAGE/runtime/logicethos-runtime.tar.zst"
      elif [[ -f "$ROOT/build/logicethos-runtime.tar" ]]; then
        cp "$ROOT/build/logicethos-runtime.tar" "$STAGE/runtime/logicethos-runtime.tar"
      fi
    fi
    tar -C "$ROOT/dist" -cf - mysecureerp-linux-installer | zstd -T0 -3 -f -o "$ROOT/dist/MySecureERP-${VERSION}-linux-x64-installer.tar.zst"
    echo "Linux installer: $ROOT/dist/MySecureERP-${VERSION}-linux-x64-installer.tar.zst"
    ;;
  Darwin)
    npx electron-builder --mac dmg "${BUILDER_ARGS[@]}"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    npx electron-builder --win nsis "${BUILDER_ARGS[@]}"
    ;;
  *)
    echo "Unsupported OS $(uname -s)" >&2
    exit 1
    ;;
esac
